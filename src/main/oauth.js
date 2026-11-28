'use strict';

// Pure Microsoft identity-platform helpers for the SMTP OAuth2 flow. No
// Electron imports here, so node:test can exercise everything except the
// browser/keychain plumbing.

const crypto = require('node:crypto');

const AUTHORITY = 'https://login.microsoftonline.com';
const DEFAULT_TENANT = 'common';
const REDIRECT_PATH = '/callback';
const SCOPES = 'openid profile email offline_access https://outlook.office.com/SMTP.Send';

function base64url(value) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomToken(bytes = 32) {
  return base64url(crypto.randomBytes(bytes));
}

function pkceChallenge(verifier) {
  return base64url(crypto.createHash('sha256').update(verifier).digest());
}

function redirectUriFor(port) {
  // Microsoft ignores the port when matching localhost redirect URIs, so the
  // admin guide only needs to register `http://localhost/callback`.
  return `http://localhost:${port}${REDIRECT_PATH}`;
}

function tokenUrl(tenant = DEFAULT_TENANT) {
  return `${AUTHORITY}/${encodeURIComponent(tenant || DEFAULT_TENANT)}/oauth2/v2.0/token`;
}

function authorizeUrl({
  clientId,
  tenant = DEFAULT_TENANT,
  redirectUri,
  state,
  codeChallenge,
  loginHint = '',
  prompt = 'select_account',
} = {}) {
  if (!clientId) throw new TypeError('clientId is required');
  if (!redirectUri) throw new TypeError('redirectUri is required');
  if (!state) throw new TypeError('state is required');
  if (!codeChallenge) throw new TypeError('codeChallenge is required');

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: SCOPES,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    response_mode: 'query',
    prompt,
  });
  if (loginHint) params.set('login_hint', loginHint);
  return `${AUTHORITY}/${encodeURIComponent(tenant || DEFAULT_TENANT)}/oauth2/v2.0/authorize?${params}`;
}

function parseCallback(input) {
  const url = new URL(String(input));
  const params = url.searchParams;
  const error = params.get('error');
  if (error) {
    return {
      error,
      errorDescription: params.get('error_description') || error,
    };
  }
  const code = params.get('code');
  if (!code) throw new Error('Microsoft sign-in returned no authorization code');
  return { code, state: params.get('state') || '' };
}

async function postForm(url, params, fetchImpl) {
  const fetchFn = fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== 'function') throw new Error('fetch is unavailable in this runtime');
  const response = await fetchFn(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams(params).toString(),
  });
  const text = await response.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    // Some error pages are not JSON; keep the raw text for the message.
    data = { raw: text };
  }
  if (!response.ok || data.error) {
    const detail = data.error_description || data.error || data.raw || `HTTP ${response.status}`;
    throw new Error(`Microsoft token request failed: ${detail}`);
  }
  return data;
}

function exchangeCode({
  clientId,
  tenant = DEFAULT_TENANT,
  redirectUri,
  code,
  codeVerifier,
}, fetchImpl) {
  if (!clientId || !redirectUri || !code || !codeVerifier) {
    return Promise.reject(new TypeError('clientId, redirectUri, code and codeVerifier are required'));
  }
  return postForm(tokenUrl(tenant), {
    grant_type: 'authorization_code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code,
    code_verifier: codeVerifier,
  }, fetchImpl).then(withObtainedAt);
}

function refreshAccessToken({
  clientId,
  tenant = DEFAULT_TENANT,
  refreshToken,
}, fetchImpl) {
  if (!clientId || !refreshToken) {
    return Promise.reject(new TypeError('clientId and refreshToken are required'));
  }
  return postForm(tokenUrl(tenant), {
    grant_type: 'refresh_token',
    client_id: clientId,
    refresh_token: refreshToken,
    scope: SCOPES,
  }, fetchImpl).then((tokens) => ({
    // Microsoft may omit the refresh token on refresh; keep the old one.
    ...withObtainedAt(tokens),
    refreshToken: tokens.refresh_token || refreshToken,
  }));
}

function withObtainedAt(tokens) {
  return {
    ...tokens,
    accessToken: tokens.access_token || tokens.accessToken || '',
    refreshToken: tokens.refresh_token || tokens.refreshToken || '',
    obtainedAt: Date.now(),
    expiresAt: Date.now() + (Number(tokens.expires_in) || 3600) * 1000,
  };
}

function decodeIdToken(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length < 2) return {};
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const parsed = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function accountEmailFromClaims(claims = {}) {
  for (const key of ['email', 'preferred_username', 'upn']) {
    if (typeof claims[key] === 'string' && claims[key].includes('@')) return claims[key].trim();
  }
  return '';
}

function needsRefresh(tokens, now = Date.now(), skewMs = 60 * 1000) {
  if (!tokens || !tokens.accessToken) return true;
  return tokenExpiresAt(tokens, now) <= now + skewMs;
}

function tokenExpiresAt(tokens, now = Date.now()) {
  if (!tokens) return 0;
  if (Number.isFinite(tokens.expiresAt)) return tokens.expiresAt;
  const seconds = Number(tokens.expires_in);
  if (!Number.isFinite(seconds)) return 0;
  return (Number(tokens.obtainedAt) || now) + seconds * 1000;
}

// Exposed for completeness/tests; nodemailer builds this itself when given
// auth: { type: 'OAuth2', user, accessToken }.
function xoauth2Token(user, accessToken) {
  return Buffer.from(
    `user=${user}\u0001auth=Bearer ${accessToken}\u0001\u0001`,
    'utf8',
  ).toString('base64');
}

module.exports = {
  AUTHORITY,
  DEFAULT_TENANT,
  SCOPES,
  REDIRECT_PATH,
  base64url,
  randomToken,
  pkceChallenge,
  redirectUriFor,
  tokenUrl,
  authorizeUrl,
  parseCallback,
  exchangeCode,
  refreshAccessToken,
  decodeIdToken,
  accountEmailFromClaims,
  needsRefresh,
  tokenExpiresAt,
  xoauth2Token,
};
