'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, dialog, ipcMain } = require('electron');
const {
  applyConfigPatch,
  getEffectiveConfig,
  hashPin,
  isConfigured,
  verifyPin,
  writeConfig,
} = require('./config');
const { writeConsentKeyword } = require('./metadata');
const { buildConsentCsv } = require('./export');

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

// Consent metadata is a side effect of delivery, never a reason to fail one:
// a read-only watched folder or malformed third-party metadata is logged.
function applyConsentKeywords(store, delivery, { writer = writeConsentKeyword, logger = console } = {}) {
  const config = getEffectiveConfig(store).consent || {};
  if (config.writeKeyword !== true) return;
  for (const photoId of delivery.photoIds) {
    const photo = store.getPhoto(photoId);
    if (!photo) continue;
    try {
      const result = writer(photo.path, delivery.consent);
      // Embedding XMP changes a JPEG's bytes; keep the store's dedupe hash in
      // sync so a watcher restart does not ingest the same photo again.
      if (result && typeof result === 'object'
          && typeof result.photoHash === 'string'
          && typeof store.updatePhotoHash === 'function') {
        store.updatePhotoHash(photo.id, result.photoHash);
      }
    } catch (err) {
      const log = logger && (logger.warn || logger.log);
      const message = (err && err.message) || String(err);
      if (typeof log === 'function') {
        log.call(logger, `[ipc] Could not write consent keyword for ${photo.path}: ${message}`);
      }
    }
  }
}

// `count` is the number of exported data rows (delivery × photo, with one row
// for a delivery that has no photos left).
function exportConsentCsv(store, userDataDir, { now = () => new Date(), fsModule = fs } = {}) {
  const deliveries = store.listDeliveries();
  const photos = new Map(store.listPhotos().map((photo) => [photo.id, photo]));
  const csv = buildConsentCsv(deliveries, photos);
  const stamp = now().toISOString().replace(/[:.]/g, '-');
  const directory = path.join(userDataDir, 'exports');
  const filePath = path.join(directory, `consent-export-${stamp}.csv`);
  fsModule.mkdirSync(directory, { recursive: true });
  fsModule.writeFileSync(filePath, csv, 'utf8');
  const count = deliveries.reduce((total, delivery) => (
    total + Math.max(1, Array.isArray(delivery.photoIds) ? delivery.photoIds.length : 0)
  ), 0);
  return { path: filePath, count };
}

function resendDelivery(store, id, payload = {}) {
  if (payload && typeof payload.email === 'string' && payload.email.trim()) {
    store.updateDelivery(id, { email: payload.email.trim() });
  }
  return store.updateDelivery(id, { status: 'queued', lastError: null, nextRetryAt: null });
}

function resolveUserDataDir(userDataDir) {
  if (typeof userDataDir === 'string' && userDataDir.trim()) return userDataDir;
  if (app && typeof app.getPath === 'function') return app.getPath('userData');
  throw new Error('userData directory is unavailable');
}

// Native folder chooser. Kept separate from registerIpc so tests can supply a
// fake dialog; cancellation resolves to null rather than throwing.
async function chooseFolder({ defaultPath, parentWindow } = {}, electronDialog = dialog) {
  if (!electronDialog || typeof electronDialog.showOpenDialog !== 'function') {
    throw new Error('Folder picker is unavailable');
  }
  const options = {
    title: 'Choose the photo folder',
    properties: ['openDirectory', 'createDirectory'],
  };
  if (typeof defaultPath === 'string' && defaultPath.trim()) {
    options.defaultPath = defaultPath.trim();
  }
  // Parent the dialog to the admin window so its sheet appears above the
  // fullscreen kiosk on macOS and behind nothing on Windows/Linux.
  const result = parentWindow && !parentWindow.isDestroyed()
    ? await electronDialog.showOpenDialog(parentWindow, options)
    : await electronDialog.showOpenDialog(options);
  if (result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0];
}

// Handler bodies live here so they can be exercised with a fake store under
// node:test; registerIpc only binds them to Electron's ipcMain.
function createHandlers({
  store,
  onSetupComplete = () => true,
  onConfigChanged = () => {},
  flushOutbox = async () => {},
  openAdmin = () => {},
  closeAdmin = () => {},
  quitApp = () => {},
  microsoft = null,
  prepareConfig = (config) => config,
  pickFolder = chooseFolder,
  getFolderDialogParent = () => null,
  userDataDir,
} = {}) {
  async function exportCsv() {
    return exportConsentCsv(store, resolveUserDataDir(userDataDir));
  }

  return {
    'booth:ping': () => 'pong',
    'booth:listPhotos': () => newestFirst(store.listActivePhotos()),
    'booth:listAllPhotos': () => store.listPhotos(),
    'booth:restorePhoto': (_event, id) => store.setPhotoState(id, 'active'),
    'booth:createDelivery': (_event, payload) => {
      const delivery = createDelivery(store, payload);
      applyConsentKeywords(store, delivery);
      return delivery;
    },
    'booth:listDeliveries': () => store.listDeliveries(),
    'booth:flushOutbox': async () => {
      await flushOutbox();
      return { ok: true };
    },
    'booth:openAdmin': () => {
      openAdmin();
      return true;
    },
    'booth:closeAdmin': () => {
      closeAdmin();
      return true;
    },
    'booth:quitApp': () => {
      quitApp();
      return true;
    },
    'booth:resendDelivery': (_event, id, payload) => resendDelivery(store, id, payload),
    'booth:deleteDelivery': (_event, id) => store.deleteDelivery(id),
    'booth:exportCsv': exportCsv,
    'booth:clearEvent': () => {
      const exported = exportConsentCsv(store, resolveUserDataDir(userDataDir));
      store.clearEvent();
      return { path: exported.path };
    },

    'booth:getConfig': () => getEffectiveConfig(store),

    'booth:pickFolder': (_event, defaultPath) => pickFolder({
      defaultPath,
      parentWindow: getFolderDialogParent(),
    }),

    'booth:setConfig': (_event, patch) => {
      const previous = getEffectiveConfig(store);
      const next = applyConfigPatch(store, patch);
      onConfigChanged(next, previous);
      return next;
    },

    'booth:setPin': (_event, pin) => {
      // writeConfig keeps other kiosk keys; only hash + salt are stored.
      const previous = getEffectiveConfig(store);
      const next = writeConfig(store, { kiosk: hashPin(pin) });
      onConfigChanged(next, previous);
      return isConfigured(next);
    },

    'booth:verifyPin': (_event, pin) => verifyPin(pin, getEffectiveConfig(store)),
    'booth:isConfigured': () => isConfigured(getEffectiveConfig(store)),

    // Admin settings screen: verify the current transport. Test messages go
    // through the outbox so a failure is visible (and retryable) in the UI.
    // Rejecting an Error keeps the message intact across IPC for the renderer.
    'booth:sendTestEmail': async (_event, payload) => {
      const to = payload && typeof payload === 'object' ? payload.to : payload;
      const recipient = typeof to === 'string' ? to.trim() : '';
      if (!isValidEmail(recipient)) throw new Error('A valid recipient email address is required');
      try {
        // Surface sign-in/token problems before queueing the test.
        await prepareConfig(getEffectiveConfig(store));
        const delivery = store.addDelivery({
          email: recipient,
          consent: false,
          consentText: '',
          photoIds: [],
          kind: 'test',
        });
        await flushOutbox();
        const result = store.getDelivery(delivery.id) || delivery;
        return {
          ok: result.status === 'sent',
          status: result.status,
          error: result.lastError,
          deliveryId: result.id,
        };
      } catch (err) {
        throw new Error((err && err.message) || String(err));
      }
    },

    'booth:microsoftStatus': () => {
      if (!microsoft) throw new Error('Microsoft OAuth is unavailable');
      return microsoft.status();
    },
    'booth:microsoftSignIn': async (_event, payload) => {
      if (!microsoft) throw new Error('Microsoft OAuth is unavailable');
      try {
        return await microsoft.signIn(payload || {});
      } catch (err) {
        throw new Error((err && err.message) || String(err));
      }
    },
    'booth:microsoftSignOut': () => {
      if (!microsoft) throw new Error('Microsoft OAuth is unavailable');
      return microsoft.signOut();
    },

    // The admin renderer calls this once the first-run setup is complete. Main
    // re-reads config and brings up the kiosk only when a PIN is actually set.
    'booth:setupComplete': () => {
      if (!isConfigured(getEffectiveConfig(store))) return false;
      return onSetupComplete(getEffectiveConfig(store)) !== false;
    },
  };
}

function registerIpc(options = {}) {
  if (registered) return;
  registered = true;
  const handlers = createHandlers(options);
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, handler);
  }
}

module.exports = {
  registerIpc,
  createHandlers,
  chooseFolder,
  applyConsentKeywords,
  exportConsentCsv,
  resendDelivery,
  newestFirst,
  isValidEmail,
  normalizeDeliveryInput,
  createDelivery,
};
