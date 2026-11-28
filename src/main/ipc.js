'use strict';

const { ipcMain } = require('electron');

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
function registerIpc({ store }) {
  if (registered) return;
  registered = true;

  ipcMain.handle('booth:ping', () => 'pong');
  ipcMain.handle('booth:listPhotos', () => newestFirst(store.listActivePhotos()));
  ipcMain.handle('booth:listDeliveries', () => store.listDeliveries());
}

module.exports = { registerIpc, newestFirst };
