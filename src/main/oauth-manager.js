'use strict';

// Main-process orchestration for Microsoft SMTP OAuth2: loopback sign-in,
// PKCE token exchange, refresh and persistence. Electron supplies
// `openExternal` and `safeStorage`; the pure parts live in oauth.js.

const http = require('node:http');
const { getEffectiveConfig, writeConfig } = require('./config');
const { smtpHostForMicrosoft } = require('./email');
const {
  REDIRECT_PATH,
  randomToken,
  pkceChallenge,
  redirectUriFor,
  authorizeUrl,
  parseCallback,
  exchangeCode,
  refreshAccessToken,
  decodeIdToken,
  accountEmailFromClaims,
  needsRefresh,
} = require('./oauth');

const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;

function trimmed(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function listen(server, host, port = 0) {
  return new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.removeListener('error', onError);
      resolve();
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    if (!server || !server.listening) return resolve();
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    server.close(() => resolve());
  });
}

function createOAuthManager({
  store,
  oauthStore,
  openExternal,
  fetchImpl,
  onConfigChanged = () => {},
  logger = console,
} = {}) {
  if (!store || typeof store.getConfig !== 'function') {
    throw new TypeError('createOAuthManager requires a store');
  }
  if (!oauthStore || typeof oauthStore.read !== 'function') {
    throw new TypeError('createOAuthManager requires an oauthStore');
  }

  let pending = null;

  function status() {
    const config = getEffectiveConfig(store);
    const oauth = config.email.oauth || {};
    const tokenInfo = oauthStore.status
      ? oauthStore.status()
      : { hasTokens: Boolean(oauthStore.read()), encrypted: false };
    return {
      clientId: oauth.clientId || '',
      tenant: oauth.tenant || 'common',
      signedInAs: oauth.signedInAs || '',
      host: config.email.smtp.host || smtpHostForMicrosoft(oauth.signedInAs),
      hasTokens: tokenInfo.hasTokens,
      encrypted: tokenInfo.encrypted,
      ready: Boolean(tokenInfo.hasTokens && oauth.signedInAs),
    };
  }

  async function prepare(config) {
    if (!config || !config.email || config.email.provider !== 'microsoft') return config;

    const oauth = config.email.oauth || {};
    const clientId = trimmed(oauth.clientId);
    const tenant = trimmed(oauth.tenant) || 'common';
    if (!clientId) {
      throw new Error('Enter the Microsoft application (client) ID in Admin → Email.');
    }

    let tokens = oauthStore.read();
    if (tokens && needsRefresh(tokens)) {
      if (!tokens.refreshToken) {
        oauthStore.clear();
        throw new Error('Microsoft sign-in expired. Sign in again in Admin → Email.');
      }
      try {
        tokens = await refreshAccessToken({ clientId, tenant, refreshToken: tokens.refreshToken }, fetchImpl);
        oauthStore.write(tokens);
      } catch (err) {
        oauthStore.clear();
        throw new Error(`Microsoft sign-in expired: ${err.message}. Sign in again in Admin → Email.`);
      }
    }
    if (!tokens || !tokens.accessToken) {
      throw new Error('Microsoft sign-in required. Open Admin → Email → Sign in with Microsoft.');
    }

    const refreshCallback = (_user, renew, callback) => {
      if (!renew) return callback(null, tokens.accessToken);
      refreshAccessToken({ clientId, tenant, refreshToken: tokens.refreshToken }, fetchImpl)
        .then((fresh) => {
          oauthStore.write(fresh);
          tokens = fresh;
          callback(null, fresh.accessToken);
        })
        .catch(callback);
    };

    // This object is in-memory only; accessToken and refreshCallback are never
    // written back to booth.json.
    return {
      ...config,
      email: {
        ...config.email,
        oauth: { ...oauth, accessToken: tokens.accessToken, refreshCallback },
      },
    };
  }

  async function signIn({ clientId: suppliedClientId, tenant: suppliedTenant, loginHint } = {}) {
    if (pending) throw new Error('Microsoft sign-in is already in progress');
    const previous = getEffectiveConfig(store);
    const oauth = previous.email.oauth || {};
    const clientId = trimmed(suppliedClientId || oauth.clientId);
    const tenant = trimmed(suppliedTenant || oauth.tenant) || 'common';
    if (!clientId) throw new Error('Enter the Microsoft application (client) ID first.');
    if (typeof openExternal !== 'function') throw new Error('Browser launch is unavailable');

    const codeVerifier = randomToken(48);
    const codeChallenge = pkceChallenge(codeVerifier);
    const state = randomToken();

    let settle;
    const callbackResult = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };

    const server = http.createServer((req, res) => {
      let parsed;
      try {
        const requestUrl = new URL(req.url || '/', 'http://localhost');
        if (requestUrl.pathname !== REDIRECT_PATH) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        parsed = parseCallback(requestUrl.toString());
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`Sign-in failed: ${err.message}`);
        finish(settle.reject, err);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><h1>Signed in</h1><p>You can close this window and return to the photo booth.</p></body></html>');
      if (parsed.error) {
        finish(settle.reject, new Error(`${parsed.errorDescription || parsed.error} (${parsed.error})`));
      } else {
        finish(settle.resolve, parsed);
      }
    });

    pending = true;
    let timer;
    try {
      await listen(server, '127.0.0.1');
      const port = server.address().port;
      const redirectUri = redirectUriFor(port);
      const url = authorizeUrl({
        clientId,
        tenant,
        redirectUri,
        state,
        codeChallenge,
        loginHint: trimmed(loginHint || oauth.signedInAs),
      });
      await openExternal(url);
      timer = setTimeout(
        () => finish(settle.reject, new Error('Microsoft sign-in timed out. Please try again.')),
        SIGN_IN_TIMEOUT_MS,
      );

      const callback = await callbackResult;
      if (callback.state !== state) throw new Error('Microsoft sign-in state did not match; please try again.');

      const tokens = await exchangeCode({
        clientId,
        tenant,
        redirectUri,
        code: callback.code,
        codeVerifier,
      }, fetchImpl);
      if (!tokens.accessToken) throw new Error('Microsoft did not return an access token.');

      oauthStore.write(tokens);
      const claims = decodeIdToken(tokens.idToken || tokens.id_token);
      const email = accountEmailFromClaims(claims) || trimmed(loginHint);
      if (!email) throw new Error('Microsoft did not return an email address. Sign in with the sending mailbox.');

      writeConfig(store, {
        email: {
          provider: 'microsoft',
          oauth: { clientId, tenant, signedInAs: email },
          smtp: {
            user: email,
            fromAddress: email,
            host: smtpHostForMicrosoft(email),
            port: 587,
            secure: false,
          },
        },
      });
      const next = getEffectiveConfig(store);
      onConfigChanged(next, previous);
      logger.log?.(`[oauth] Signed in to Microsoft as ${email}`);
      return status();
    } catch (err) {
      logger.warn?.(`[oauth] Sign-in failed: ${err.message}`);
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      await closeServer(server);
      pending = false;
    }
  }

  function signOut() {
    oauthStore.clear();
    const previous = getEffectiveConfig(store);
    writeConfig(store, { email: { oauth: { signedInAs: '' } } });
    onConfigChanged(getEffectiveConfig(store), previous);
    return status();
  }

  return { status, prepare, signIn, signOut };
}

module.exports = { createOAuthManager, SIGN_IN_TIMEOUT_MS };
