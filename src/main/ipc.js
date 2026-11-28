'use strict';

const { ipcMain } = require('electron');
const {
  applyConfigPatch,
  getEffectiveConfig,
  hashPin,
  isConfigured,
  verifyPin,
  writeConfig,
} = require('./config');
const { sendTestEmail } = require('./email');

let registered = false;

// The renderer does the same minimal check; main re-checks because a kiosk
// script is not a trusted input boundary.
const BASIC_EMAIL = /^[^\s@]+@[^\s@]+$/;

function photoTime(photo) {
  const time = Date.parse(photo.capturedAt || photo.createdAt || '');
  return Number.isFinite(time) ? time : 0;
}

// Newest first; capturedAt is the camera time when available, createdAt the
// fallback for files without EXIF.
function newestFirst(photos) {
  return [...photos].sort((a, b) => photoTime(b) - photoTime(a));
}

function isValidEmail(value) {
  return typeof value === 'string' && BASIC_EMAIL.test(value.trim());
}

function normalizeDeliveryInput(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new TypeError('Delivery details must be an object');
  }
  const email = typeof payload.email === 'string' ? payload.email.trim() : '';
  if (!isValidEmail(email)) throw new TypeError('Please enter a valid email address');
  if (typeof payload.consent !== 'boolean') {
    throw new TypeError('Consent must be either true or false');
  }
  if (!Array.isArray(payload.photoIds) || payload.photoIds.length === 0) {
    throw new TypeError('Select at least one photo to send');
  }
  if (payload.photoIds.some((id) => typeof id !== 'string' || !id.trim())) {
    throw new TypeError('Invalid photo selection');
  }
  return {
    email,
    consent: payload.consent,
    photoIds: [...new Set(payload.photoIds)],
  };
}

// Validate before writing anything: two guests selecting the same photo must
// not both get a delivery for it. The whole check-and-claim is synchronous, so
// no other IPC handler can interleave between validation and claiming.
function createDelivery(store, payload) {
  if (!store || typeof store.listActivePhotos !== 'function'
    || typeof store.getPhoto !== 'function' || typeof store.addDelivery !== 'function'
    || typeof store.setPhotoState !== 'function') {
    throw new TypeError('createDelivery requires a store');
  }

  const { email, consent, photoIds } = normalizeDeliveryInput(payload);
  const activeIds = new Set(store.listActivePhotos().map((photo) => photo.id));
  const unavailable = photoIds.filter((id) => !activeIds.has(id));
  if (unavailable.length > 0) {
    if (unavailable.some((id) => !store.getPhoto(id))) {
      throw new Error('One or more photos no longer exist. Please refresh and select again.');
    }
    throw new Error('Another guest has already claimed one of these photos. Please select again.');
  }

  const consentConfig = getEffectiveConfig(store).consent || {};
  const consentText = typeof consentConfig.wording === 'string' ? consentConfig.wording : '';
  const delivery = store.addDelivery({ email, consent, consentText, photoIds });
  for (const photoId of photoIds) {
    store.setPhotoState(photoId, 'claimed', delivery.id);
  }
  return { ...delivery, photoIds: [...delivery.photoIds] };
}

function registerIpc({
  store,
  onSetupComplete = () => true,
  onConfigChanged = () => {},
} = {}) {
  if (registered) return;
  registered = true;

  ipcMain.handle('booth:ping', () => 'pong');
  ipcMain.handle('booth:listPhotos', () => newestFirst(store.listActivePhotos()));
  ipcMain.handle('booth:createDelivery', (_event, payload) => createDelivery(store, payload));
  ipcMain.handle('booth:listDeliveries', () => store.listDeliveries());

  ipcMain.handle('booth:getConfig', () => getEffectiveConfig(store));

  ipcMain.handle('booth:setConfig', (_event, patch) => {
    const previous = getEffectiveConfig(store);
    const next = applyConfigPatch(store, patch);
    onConfigChanged(next, previous);
    return next;
  });

  ipcMain.handle('booth:setPin', (_event, pin) => {
    // writeConfig keeps other kiosk keys; only hash + salt are stored.
    const previous = getEffectiveConfig(store);
    const next = writeConfig(store, { kiosk: hashPin(pin) });
    onConfigChanged(next, previous);
    return isConfigured(next);
  });

  ipcMain.handle('booth:verifyPin', (_event, pin) => verifyPin(pin, getEffectiveConfig(store)));
  ipcMain.handle('booth:isConfigured', () => isConfigured(getEffectiveConfig(store)));

  // Admin settings screen: verify the current transport without queuing mail.
  // Rejecting an Error keeps the message intact across IPC for the renderer.
  ipcMain.handle('booth:sendTestEmail', async (_event, payload) => {
    const to = payload && typeof payload === 'object' ? payload.to : payload;
    try {
      await sendTestEmail(getEffectiveConfig(store), to);
      return { ok: true };
    } catch (err) {
      throw new Error((err && err.message) || String(err));
    }
  });

  // The admin renderer calls this once the first-run setup is complete. Main
  // re-reads config and brings up the kiosk only when a PIN is actually set.
  ipcMain.handle('booth:setupComplete', () => {
    if (!isConfigured(getEffectiveConfig(store))) return false;
    return onSetupComplete(getEffectiveConfig(store)) !== false;
  });
}

module.exports = {
  registerIpc,
  newestFirst,
  isValidEmail,
  normalizeDeliveryInput,
  createDelivery,
};
