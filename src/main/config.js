'use strict';

// Pure-Node config helpers: no Electron imports so they can be used from
// node:test. The store only shallow-merges patches, so nested config objects
// are merged here before anything reads them.

const crypto = require('node:crypto');

const EMAIL_PROVIDERS = ['smtp', 'gmail', 'ses', 'mailgun', 'sendgrid', 'workspace', 'microsoft'];

// Google/Microsoft password SMTP options were retired; old saved values move
// to the Microsoft OAuth provider so the admin panel shows a usable choice.
const LEGACY_MICROSOFT_PROVIDERS = new Set(['o365', 'outlook']);

const DEFAULT_CONFIG = {
  watchedFolder: '',
  display: 'primary',
  gallery: { timeoutMinutes: 15 },
  delivery: {
    resizeLongEdge: 2560,
    jpegQuality: 85,
    zipThresholdBytes: 18 * 1024 * 1024,
  },
  outbox: {
    retryDelaysMinutes: [5, 10, 15, 30, 60],
    rateLimitFallbackMinutes: 15,
  },
  email: {
    provider: 'smtp',
    region: '',
    oauth: {
      clientId: '',
      tenant: 'common',
      signedInAs: '',
    },
    smtp: {
      host: '',
      port: 587,
      secure: false,
      user: '',
      pass: '',
      fromName: 'Santa Photos',
      fromAddress: '',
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
  kiosk: {
    pinHash: '',
    pinSalt: '',
    adminShortcut: 'Alt+Command+A',
    autoLaunch: false,
  },
};

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Recursive merge for plain objects; arrays and scalars from `patch` win.
function deepMerge(base, patch) {
  const result = isPlainObject(base) ? { ...base } : {};
  if (!isPlainObject(patch)) return result;
  for (const [key, value] of Object.entries(patch)) {
    result[key] = isPlainObject(value)
      ? deepMerge(isPlainObject(result[key]) ? result[key] : {}, value)
      : value;
  }
  return result;
}

function getPath(object, path) {
  return path.split('.').reduce(
    (value, key) => (value == null ? undefined : value[key]),
    object,
  );
}

function hasPath(object, path) {
  let current = object;
  for (const key of path.split('.')) {
    if (!isPlainObject(current) || !Object.prototype.hasOwnProperty.call(current, key)) return false;
    current = current[key];
  }
  return true;
}

function setPath(object, path, value) {
  const keys = path.split('.');
  let current = object;
  for (const key of keys.slice(0, -1)) {
    if (!isPlainObject(current[key])) current[key] = {};
    current = current[key];
  }
  current[keys[keys.length - 1]] = value;
}

// Missing keys (including whole nested sections from older installs) get their
// defaults; stored values always win. Neither input is mutated.
function getEffectiveConfig(store) {
  if (!store || typeof store.getConfig !== 'function') {
    throw new TypeError('getEffectiveConfig requires a store');
  }
  const stored = store.getConfig();
  if (isPlainObject(stored) && isPlainObject(stored.email)
      && LEGACY_MICROSOFT_PROVIDERS.has(stored.email.provider)) {
    return deepMerge(DEFAULT_CONFIG, {
      ...stored,
      email: { ...stored.email, provider: 'microsoft' },
    });
  }
  return deepMerge(DEFAULT_CONFIG, stored);
}

function asString(value, label) {
  if (typeof value !== 'string') throw new TypeError(`${label} must be a string`);
  return value;
}

function asBoolean(value, label) {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new TypeError(`${label} must be a boolean`);
}

function asNumber(value, label, { min, max, integer = false } = {}) {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number)) {
    throw new TypeError(`${label} must be a number`);
  }
  if (integer && !Number.isInteger(number)) throw new TypeError(`${label} must be a whole number`);
  if (min != null && number < min) throw new RangeError(`${label} must be at least ${min}`);
  if (max != null && number > max) throw new RangeError(`${label} must be at most ${max}`);
  return number;
}

function asEnum(value, allowed, label) {
  if (!allowed.includes(value)) throw new TypeError(`${label} must be one of: ${allowed.join(', ')}`);
  return value;
}

// Comma-separated text from the admin form is normalized into a number array.
function asMinuteList(value, label) {
  const items = Array.isArray(value)
    ? value
    : (typeof value === 'string' ? value.split(',') : null);
  if (!Array.isArray(items) || items.length === 0 || items.length > 12) {
    throw new TypeError(`${label} must be a list of 1 to 12 minute values`);
  }
  return items.map((item) => {
    const trimmed = typeof item === 'string' ? item.trim() : item;
    return asNumber(trimmed === '' ? NaN : trimmed, label, { integer: true, min: 1, max: 1440 });
  });
}

// Only known settings are accepted. Unknown keys (and raw PIN fields, which
// must go through setPin) are ignored rather than being persisted.
const PATCH_VALIDATORS = {
  watchedFolder: (value) => asString(value, 'watchedFolder'),
  display: (value) => asString(value, 'display'),
  'gallery.timeoutMinutes': (value) => asNumber(value, 'gallery.timeoutMinutes', { min: 0.1 }),
  'delivery.resizeLongEdge': (value) => asNumber(value, 'delivery.resizeLongEdge', { integer: true, min: 1 }),
  'delivery.jpegQuality': (value) => asNumber(value, 'delivery.jpegQuality', { integer: true, min: 1, max: 100 }),
  'delivery.zipThresholdBytes': (value) => asNumber(value, 'delivery.zipThresholdBytes', { integer: true, min: 0 }),
  'outbox.retryDelaysMinutes': (value) => asMinuteList(value, 'outbox.retryDelaysMinutes'),
  'outbox.rateLimitFallbackMinutes': (value) => asNumber(value, 'outbox.rateLimitFallbackMinutes', { integer: true, min: 1, max: 1440 }),
  'email.provider': (value) => asEnum(value, EMAIL_PROVIDERS, 'email.provider'),
  'email.region': (value) => asString(value, 'email.region'),
  'email.oauth.clientId': (value) => asString(value, 'email.oauth.clientId'),
  'email.oauth.tenant': (value) => asString(value, 'email.oauth.tenant'),
  'email.oauth.signedInAs': (value) => asString(value, 'email.oauth.signedInAs'),
  'email.smtp.host': (value) => asString(value, 'email.smtp.host'),
  'email.smtp.port': (value) => asNumber(value, 'email.smtp.port', { integer: true, min: 1, max: 65535 }),
  'email.smtp.secure': (value) => asBoolean(value, 'email.smtp.secure'),
  'email.smtp.user': (value) => asString(value, 'email.smtp.user'),
  'email.smtp.pass': (value) => asString(value, 'email.smtp.pass'),
  'email.smtp.fromName': (value) => asString(value, 'email.smtp.fromName'),
  'email.smtp.fromAddress': (value) => asString(value, 'email.smtp.fromAddress'),
  'email.subject': (value) => asString(value, 'email.subject'),
  'email.bodyFormat': (value) => asEnum(value, ['text', 'html'], 'email.bodyFormat'),
  'email.bodyTemplate': (value) => asString(value, 'email.bodyTemplate'),
  'consent.enabled': (value) => asBoolean(value, 'consent.enabled'),
  'consent.wording': (value) => asString(value, 'consent.wording'),
  'consent.writeKeyword': (value) => asBoolean(value, 'consent.writeKeyword'),
  'kiosk.adminShortcut': (value) => asString(value, 'kiosk.adminShortcut'),
  'kiosk.autoLaunch': (value) => asBoolean(value, 'kiosk.autoLaunch'),
};

function normalizeConfigPatch(patch) {
  if (!isPlainObject(patch)) throw new TypeError('Config patch must be an object');
  const normalized = {};
  for (const [path, validate] of Object.entries(PATCH_VALIDATORS)) {
    if (hasPath(patch, path)) setPath(normalized, path, validate(getPath(patch, path)));
  }
  return normalized;
}

// Write a partial patch without clobbering sibling config keys (the store's
// own setConfig is shallow). Returns the full effective config.
function writeConfig(store, patch) {
  if (!isPlainObject(patch)) throw new TypeError('Config patch must be an object');
  const next = deepMerge(getEffectiveConfig(store), patch);
  store.setConfig(next);
  return next;
}

function applyConfigPatch(store, patch) {
  return writeConfig(store, normalizeConfigPatch(patch));
}

function newSalt() {
  return crypto.randomBytes(16).toString('hex');
}

// Plaintext PIN is never persisted: only sha256(salt + pin) and its salt.
function hashPin(pin, salt = newSalt()) {
  if (typeof pin !== 'string' || pin.length < 4 || pin.length > 64) {
    throw new TypeError('PIN must be a string of 4 to 64 characters');
  }
  if (typeof salt !== 'string' || !salt) throw new TypeError('PIN salt must be a non-empty string');
  return {
    pinSalt: salt,
    pinHash: crypto.createHash('sha256').update(salt + pin).digest('hex'),
  };
}

function verifyPin(pin, config = {}) {
  if (typeof pin !== 'string') return false;
  const kiosk = config && config.kiosk ? config.kiosk : config || {};
  const { pinHash, pinSalt = '' } = kiosk;
  if (typeof pinHash !== 'string' || !/^[0-9a-f]{64}$/i.test(pinHash)) return false;
  const actual = crypto.createHash('sha256').update(`${pinSalt}${pin}`).digest('hex');
  const left = Buffer.from(actual, 'hex');
  const right = Buffer.from(pinHash, 'hex');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function isConfigured(config = {}) {
  const kiosk = config && config.kiosk ? config.kiosk : config || {};
  return typeof kiosk.pinHash === 'string' && kiosk.pinHash.length > 0;
}

module.exports = {
  DEFAULT_CONFIG,
  EMAIL_PROVIDERS,
  deepMerge,
  getEffectiveConfig,
  normalizeConfigPatch,
  writeConfig,
  applyConfigPatch,
  hashPin,
  verifyPin,
  isConfigured,
};
