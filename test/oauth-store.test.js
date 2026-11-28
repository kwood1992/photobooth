'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createOAuthStore, encodeTokens, decodeTokens } = require('../src/main/oauth-store');

function tokenFixture() {
  return { accessToken: 'access', refreshToken: 'refresh', expiresAt: 12345 };
}

function tempStore(t, safeStorage) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-oauth-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return createOAuthStore({ filePath: path.join(dir, 'nested', 'oauth-tokens.json'), safeStorage });
}

const fakeKeychain = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(`sealed:${text}`, 'utf8'),
  decryptString: (buffer) => Buffer.from(String(buffer.toString('utf8')).replace(/^sealed:/, ''), 'utf8'),
};

test('tokens round-trip through the encrypted store', (t) => {
  const store = tempStore(t, fakeKeychain);
  assert.equal(store.read(), null);
  assert.equal(store.status().hasTokens, false);

  const record = store.write(tokenFixture());
  assert.equal(record.encrypted, true);
  assert.equal(store.status().hasTokens, true);
  assert.equal(store.status().encrypted, true);
  assert.deepEqual(store.read(), tokenFixture());

  const raw = JSON.parse(fs.readFileSync(store.filePath, 'utf8'));
  assert.match(Buffer.from(raw.data, 'base64').toString('utf8'), /^sealed:/);
  assert.doesNotMatch(fs.readFileSync(store.filePath, 'utf8'), /access/);
});

test('fallback store works without an OS keychain and is flagged unencrypted', (t) => {
  const noKeychain = { isEncryptionAvailable: () => false };
  const store = tempStore(t, noKeychain);
  const record = store.write(tokenFixture());
  assert.equal(record.encrypted, false);
  assert.equal(store.status().encrypted, false);
  assert.deepEqual(store.read(), tokenFixture());
});

test('encrypted records cannot be read without keychain support', () => {
  const record = encodeTokens(tokenFixture(), fakeKeychain);
  assert.throws(
    () => decodeTokens(record, { isEncryptionAvailable: () => false }),
    /keychain access is unavailable/,
  );
});

test('clear removes the token file without error when absent', (t) => {
  const store = tempStore(t, fakeKeychain);
  store.clear();
  store.clear();
  assert.equal(store.read(), null);
});
