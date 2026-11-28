'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../src/main/store');
const { getEffectiveConfig, writeConfig } = require('../src/main/config');
const { createOAuthStore } = require('../src/main/oauth-store');
const { createOAuthManager } = require('../src/main/oauth-manager');

function setup(t, { tokens = null, signedInAs = '' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-oauth-manager-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createStore(path.join(dir, 'booth.json'));
  writeConfig(store, {
    email: {
      provider: 'microsoft',
      oauth: { clientId: 'client-123', tenant: 'common', signedInAs },
      smtp: {
        host: '', port: 587, secure: false,
        user: signedInAs, fromAddress: signedInAs,
      },
    },
  });
  const oauthStore = createOAuthStore({
    filePath: path.join(dir, 'oauth-tokens.json'),
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (text) => Buffer.from(`sealed:${text}`, 'utf8'),
      decryptString: (buffer) => Buffer.from(buffer.toString('utf8').replace(/^sealed:/, ''), 'utf8'),
    },
  });
  if (tokens) oauthStore.write(tokens);
  return { store, oauthStore, dir };
}

test('prepare leaves non-Microsoft configs untouched', async (t) => {
  const { store, oauthStore } = setup(t);
  const manager = createOAuthManager({ store, oauthStore });
  const stored = getEffectiveConfig(store);
  const config = { ...stored, email: { ...stored.email, provider: 'smtp' } };
  assert.equal(await manager.prepare(config), config);
});

test('prepare adds an in-memory access token without mutating stored config', async (t) => {
  const tokens = {
    accessToken: 'fresh',
    refreshToken: 'refresh',
    expiresAt: Date.now() + 60 * 60 * 1000,
  };
  const { store, oauthStore } = setup(t, { tokens, signedInAs: 'someone@hotmail.com' });
  const manager = createOAuthManager({ store, oauthStore });
  const config = getEffectiveConfig(store);
  const prepared = await manager.prepare(config);

  assert.equal(prepared.email.oauth.accessToken, 'fresh');
  assert.equal(typeof prepared.email.oauth.refreshCallback, 'function');
  assert.equal(config.email.oauth.accessToken, undefined);
});

test('prepare refreshes expired tokens and persists the replacement', async (t) => {
  const expired = {
    accessToken: 'old',
    refreshToken: 'refresh-1',
    expiresAt: Date.now() - 1000,
  };
  const { store, oauthStore } = setup(t, { tokens: expired, signedInAs: 'someone@contoso.com' });
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        access_token: 'renewed', refresh_token: 'refresh-2', expires_in: 3600,
      }),
    };
  };
  const manager = createOAuthManager({ store, oauthStore, fetchImpl });
  const prepared = await manager.prepare(getEffectiveConfig(store));

  assert.equal(prepared.email.oauth.accessToken, 'renewed');
  assert.equal(oauthStore.read().refreshToken, 'refresh-2');
  assert.equal(calls.length, 1);
  assert.equal(new URLSearchParams(calls[0].options.body).get('grant_type'), 'refresh_token');
});

test('prepare fails clearly when no sign-in has happened', async (t) => {
  const { store, oauthStore } = setup(t);
  const manager = createOAuthManager({ store, oauthStore });
  await assert.rejects(
    manager.prepare(getEffectiveConfig(store)),
    /Microsoft sign-in required/,
  );
});

test('status reports sign-in readiness and keychain encryption', (t) => {
  const { store, oauthStore } = setup(t, {
    tokens: { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3600000 },
    signedInAs: 'someone@hotmail.com',
  });
  const manager = createOAuthManager({ store, oauthStore });
  const status = manager.status();
  assert.equal(status.ready, true);
  assert.equal(status.encrypted, true);
  assert.equal(status.host, 'smtp-mail.outlook.com');
  assert.equal(status.signedInAs, 'someone@hotmail.com');
});

test('signOut clears tokens and the signed-in address', (t) => {
  const { store, oauthStore } = setup(t, {
    tokens: { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3600000 },
    signedInAs: 'someone@hotmail.com',
  });
  const manager = createOAuthManager({ store, oauthStore });
  const status = manager.signOut();
  assert.equal(status.ready, false);
  assert.equal(status.signedInAs, '');
  assert.equal(oauthStore.read(), null);
});
