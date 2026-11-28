'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  DEFAULT_CONFIG,
  getEffectiveConfig,
  normalizeConfigPatch,
  applyConfigPatch,
  hashPin,
  verifyPin,
  isConfigured,
} = require('../src/main/config');
const { createStore } = require('../src/main/store');

function storePath(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'booth.json');
}

test('DEFAULT_CONFIG has the expected shape', () => {
  assert.deepEqual(DEFAULT_CONFIG, {
    watchedFolder: '',
    display: 'primary',
    gallery: { timeoutMinutes: 15 },
    delivery: { resizeLongEdge: 2560, jpegQuality: 85, zipThresholdBytes: 18 * 1024 * 1024 },
    outbox: { retryDelaysMinutes: [5, 10, 15, 30, 60], rateLimitFallbackMinutes: 15 },
    email: {
      provider: 'smtp',
      region: '',
      oauth: { clientId: '', tenant: 'common', signedInAs: '' },
      smtp: {
        host: '', port: 587, secure: false, user: '', pass: '',
        fromName: 'Santa Photos', fromAddress: '',
      },
      subject: 'Your Santa photos',
      bodyFormat: 'text',
      bodyTemplate: 'Here are your photos!',
    },
    consent: {
      enabled: true,
      wording: 'I give permission to use these photos on social media and for marketing (on behalf of myself and any minors in the photo).',
      writeKeyword: true,
    },
    kiosk: { pinHash: '', pinSalt: '', adminShortcut: 'Alt+Command+A', autoLaunch: false },
  });
});

test('getEffectiveConfig deep-merges nested defaults without mutating inputs', () => {
  const stored = {
    watchedFolder: '/photos',
    gallery: { timeoutMinutes: 5 },
    email: { smtp: { host: 'smtp.example.com' } },
    kiosk: { pinHash: 'abc', pinSalt: 'def' },
  };
  const snapshot = structuredClone(stored);
  const config = getEffectiveConfig({ getConfig: () => stored });

  assert.equal(config.watchedFolder, '/photos');
  assert.equal(config.display, 'primary');
  assert.deepEqual(config.gallery, { timeoutMinutes: 5 });
  assert.deepEqual(config.delivery, DEFAULT_CONFIG.delivery);
  assert.equal(config.email.smtp.host, 'smtp.example.com');
  assert.equal(config.email.smtp.port, 587);
  assert.equal(config.email.provider, 'smtp');
  assert.equal(config.kiosk.adminShortcut, 'Alt+Command+A');
  assert.equal(config.kiosk.pinHash, 'abc');
  assert.deepEqual(stored, snapshot);
  assert.deepEqual(DEFAULT_CONFIG.email.smtp.host, '');
});

test('legacy Microsoft provider values migrate to OAuth', (t) => {
  const store = createStore(storePath(t));
  store.setConfig({
    email: { provider: 'outlook', smtp: { host: 'smtp-mail.outlook.com' } },
  });
  const config = getEffectiveConfig(store);
  assert.equal(config.email.provider, 'microsoft');
  assert.equal(config.email.smtp.host, 'smtp-mail.outlook.com');

  const next = applyConfigPatch(store, { email: { smtp: { port: 587 } } });
  assert.equal(next.email.provider, 'microsoft');
  assert.equal(getEffectiveConfig(store).email.provider, 'microsoft');
});

test('getEffectiveConfig works with a real empty store', (t) => {
  const config = getEffectiveConfig(createStore(storePath(t)));
  assert.deepEqual(config, DEFAULT_CONFIG);
});

test('normalizeConfigPatch validates known fields and drops unknown/PIN fields', () => {
  const patch = normalizeConfigPatch({
    gallery: { timeoutMinutes: '20' },
    delivery: { resizeLongEdge: '1920', jpegQuality: 90 },
    outbox: { retryDelaysMinutes: '2, 4, 8', rateLimitFallbackMinutes: '20' },
    email: { provider: 'gmail', bodyFormat: 'html', smtp: { port: '465', secure: 'true' } },
    consent: { enabled: false },
    kiosk: { pinHash: 'attacker-hash', pinSalt: 'attacker-salt' },
    somethingNew: { nested: true },
  });

  assert.deepEqual(patch, {
    gallery: { timeoutMinutes: 20 },
    delivery: { resizeLongEdge: 1920, jpegQuality: 90 },
    outbox: { retryDelaysMinutes: [2, 4, 8], rateLimitFallbackMinutes: 20 },
    email: { provider: 'gmail', bodyFormat: 'html', smtp: { port: 465, secure: true } },
    consent: { enabled: false },
  });
  assert.throws(() => normalizeConfigPatch(null), TypeError);
  assert.throws(() => normalizeConfigPatch({ email: { provider: 'carrier-pigeon' } }), TypeError);
  assert.throws(() => normalizeConfigPatch({ email: { bodyFormat: 'rtf' } }), TypeError);
  assert.throws(() => normalizeConfigPatch({ outbox: { retryDelaysMinutes: '5, nope' } }), TypeError);
  assert.throws(() => normalizeConfigPatch({ outbox: { retryDelaysMinutes: [] } }), TypeError);
  assert.throws(() => normalizeConfigPatch({ outbox: { rateLimitFallbackMinutes: 0 } }), RangeError);
  assert.throws(() => normalizeConfigPatch({ delivery: { jpegQuality: 101 } }), RangeError);
  assert.throws(() => normalizeConfigPatch({ email: { smtp: { port: 70000 } } }), RangeError);
  assert.throws(() => normalizeConfigPatch({ consent: { enabled: 'maybe' } }), TypeError);
});

test('applyConfigPatch merges nested changes without clobbering siblings', (t) => {
  const store = createStore(storePath(t));
  const before = getEffectiveConfig(store);
  const next = applyConfigPatch(store, {
    email: { smtp: { host: 'smtp.example.com' } },
    gallery: { timeoutMinutes: 30 },
  });

  assert.equal(next.email.smtp.host, 'smtp.example.com');
  assert.equal(next.email.smtp.pass, before.email.smtp.pass);
  assert.equal(next.email.subject, before.email.subject);
  assert.equal(next.gallery.timeoutMinutes, 30);
  assert.deepEqual(next.delivery, before.delivery);

  const reloaded = getEffectiveConfig(store);
  assert.equal(reloaded.email.smtp.host, 'smtp.example.com');
  assert.equal(reloaded.gallery.timeoutMinutes, 30);
  assert.equal(reloaded.consent.wording, before.consent.wording);
});

test('hashPin stores only sha256(salt + pin) and uses a fresh random salt', () => {
  const fixed = hashPin('1234', 'fixed-salt');
  assert.deepEqual(fixed, {
    pinSalt: 'fixed-salt',
    pinHash: crypto.createHash('sha256').update('fixed-salt1234').digest('hex'),
  });

  const first = hashPin('1234');
  const second = hashPin('1234');
  assert.match(first.pinSalt, /^[0-9a-f]{32}$/);
  assert.notEqual(first.pinSalt, second.pinSalt);
  assert.notEqual(first.pinHash, second.pinHash);
  assert.ok(!JSON.stringify(first).includes('1234'));

  assert.throws(() => hashPin('123'), TypeError);
  assert.throws(() => hashPin(1234), TypeError);
});

test('verifyPin checks the hash and tolerates missing or malformed config', () => {
  const { pinHash, pinSalt } = hashPin('santa42');
  assert.equal(verifyPin('santa42', { pinHash, pinSalt }), true);
  assert.equal(verifyPin('santa4', { pinHash, pinSalt }), false);
  assert.equal(verifyPin('santa42', { kiosk: { pinHash, pinSalt } }), true);
  assert.equal(verifyPin('santa42', {}), false);
  assert.equal(verifyPin('santa42', { pinHash: 'not-a-hash', pinSalt }), false);
  assert.equal(verifyPin(null, { pinHash, pinSalt }), false);
});

test('isConfigured reflects whether a PIN hash has been stored', (t) => {
  const store = createStore(storePath(t));
  assert.equal(isConfigured(getEffectiveConfig(store)), false);

  const { pinHash, pinSalt } = hashPin('1234');
  const config = getEffectiveConfig(store);
  store.setConfig({ ...config, kiosk: { ...config.kiosk, pinHash, pinSalt } });

  assert.equal(isConfigured(getEffectiveConfig(store)), true);
});
