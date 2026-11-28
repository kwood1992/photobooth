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

let registered = false;

function photoTime(photo) {
  const time = Date.parse(photo.capturedAt || photo.createdAt || '');
  return Number.isFinite(time) ? time : 0;
}

// Newest first; capturedAt is the camera time when available, createdAt the
// fallback for files without EXIF.
function newestFirst(photos) {
  return [...photos].sort((a, b) => photoTime(b) - photoTime(a));
}

// Tickets for capture, email delivery and consent will add their own handlers.
function registerIpc({
  store,
  onSetupComplete = () => true,
  onConfigChanged = () => {},
} = {}) {
  if (registered) return;
  registered = true;

  ipcMain.handle('booth:ping', () => 'pong');
  ipcMain.handle('booth:listPhotos', () => newestFirst(store.listActivePhotos()));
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

  // The admin renderer calls this once the first-run setup is complete. Main
  // re-reads config and brings up the kiosk only when a PIN is actually set.
  ipcMain.handle('booth:setupComplete', () => {
    if (!isConfigured(getEffectiveConfig(store))) return false;
    return onSetupComplete(getEffectiveConfig(store)) !== false;
  });
}

module.exports = { registerIpc, newestFirst };
