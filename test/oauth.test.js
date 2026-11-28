'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SCOPES,
  base64url,
  pkceChallenge,
  randomToken,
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
} = require('../src/main/oauth');

test('PKCE challenge is a deterministic S256 hash of the verifier', () => {
  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  assert.equal(
    pkceChallenge(verifier),
    'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  );
  assert.notEqual(randomToken(), randomToken());
  assert.equal(base64url('hello'), 'aGVsbG8');
});

test('authorize URL uses the common tenant, loopback redirect and SMTP.Send scope', () => {
  const url = new URL(authorizeUrl({
    clientId: 'client-123',
    tenant: 'common',
    redirectUri: redirectUriFor(54321),
    state: 'state-value',
    codeChallenge: 'challenge-value',
    loginHint: 'someone@hotmail.com',
  }));
  assert.equal(url.origin + url.pathname, 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
  assert.equal(url.searchParams.get('client_id'), 'client-123');
  assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:54321/callback');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('state'), 'state-value');
  assert.equal(url.searchParams.get('prompt'), 'select_account');
  assert.equal(url.searchParams.get('login_hint'), 'someone@hotmail.com');
  assert.match(url.searchParams.get('scope'), /SMTP\.Send/);
  assert.match(url.searchParams.get('scope'), /offline_access/);
  assert.ok(SCOPES.includes('https://outlook.office.com/SMTP.Send'));
});

test('token URL honours a specific tenant', () => {
  assert.equal(
    tokenUrl('contoso.com'),
    'https://login.microsoftonline.com/contoso.com/oauth2/v2.0/token',
  );
});

test('callback parsing returns code and state, or Microsoft error details', () => {
  assert.deepEqual(
    parseCallback('http://localhost:1234/callback?code=abc&state=xyz'),
    { code: 'abc', state: 'xyz' },
  );
  assert.deepEqual(
    parseCallback('http://localhost:1234/callback?error=access_denied&error_description=No'),
    { error: 'access_denied', errorDescription: 'No' },
  );
  assert.throws(
    () => parseCallback('http://localhost:1234/callback?state=xyz'),
    /no authorization code/,
  );
});

function fakeFetch(responses) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({ url, options });
    const next = responses.shift();
    return {
      ok: next.ok !== false,
      status: next.status || 200,
      text: async () => JSON.stringify(next.body || {}),
    };
  };
  return { fn, calls };
}

test('exchangeCode posts PKCE fields and normalizes tokens', async () => {
  const { fn, calls } = fakeFetch([{
    body: {
      access_token: 'access',
      refresh_token: 'refresh',
      expires_in: 3600,
      id_token: 'ignored',
    },
  }]);
  const tokens = await exchangeCode({
    clientId: 'client-123',
    tenant: 'common',
    redirectUri: 'http://localhost:1234/callback',
    code: 'auth-code',
    codeVerifier: 'verifier',
  }, fn);

  assert.equal(tokens.accessToken, 'access');
  assert.equal(tokens.refreshToken, 'refresh');
  assert.ok(tokens.expiresAt > Date.now());
  assert.equal(calls[0].url, tokenUrl('common'));
  const body = new URLSearchParams(calls[0].options.body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code_verifier'), 'verifier');
  assert.equal(body.get('client_id'), 'client-123');
});

test('refreshAccessToken keeps the refresh token when Microsoft omits it', async () => {
  const { fn, calls } = fakeFetch([{ body: { access_token: 'new-access', expires_in: 1800 } }]);
  const tokens = await refreshAccessToken({
    clientId: 'client-123',
    refreshToken: 'old-refresh',
  }, fn);
  assert.equal(tokens.accessToken, 'new-access');
  assert.equal(tokens.refreshToken, 'old-refresh');
  const body = new URLSearchParams(calls[0].options.body);
  assert.equal(body.get('grant_type'), 'refresh_token');
  assert.equal(body.get('refresh_token'), 'old-refresh');
});

test('token endpoint errors include Microsoft description', async () => {
  const { fn } = fakeFetch([{
    ok: false,
    status: 400,
    body: { error: 'invalid_grant', error_description: 'Bad code' },
  }]);
  await assert.rejects(
    exchangeCode({
      clientId: 'c', redirectUri: 'http://localhost/callback', code: 'bad', codeVerifier: 'v',
    }, fn),
    /Microsoft token request failed: Bad code/,
  );
});

test('ID token claims provide the sending mailbox, and expiry drives refresh', () => {
  const payload = base64url(JSON.stringify({ preferred_username: 'person@outlook.com' }));
  const claims = decodeIdToken(`header.${payload}.signature`);
  assert.equal(accountEmailFromClaims(claims), 'person@outlook.com');
  assert.equal(accountEmailFromClaims({ upn: 'user@contoso.com' }), 'user@contoso.com');
  assert.deepEqual(decodeIdToken('not-a-jwt'), {});

  const now = 1_000_000;
  const tokens = { accessToken: 'a', obtainedAt: now, expires_in: 100 };
  assert.equal(tokenExpiresAt(tokens, now), now + 100_000);
  assert.equal(needsRefresh(tokens, now), false);
  assert.equal(needsRefresh(tokens, now + 50_000), true);
  assert.equal(needsRefresh(null, now), true);
});

test('XOAUTH2 string uses control-A separators', () => {
  const encoded = xoauth2Token('user@example.com', 'token');
  assert.equal(
    Buffer.from(encoded, 'base64').toString('utf8'),
    'user=user@example.com\u0001auth=Bearer token\u0001\u0001',
  );
});
