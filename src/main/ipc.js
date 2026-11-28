'use strict';

const { ipcMain } = require('electron');

let registered = false;

// Skeleton only: tickets for capture, email delivery and consent will add
// their own handlers here.
function registerIpc({ store }) {
  if (registered) return;
  registered = true;

  ipcMain.handle('booth:ping', () => 'pong');
  ipcMain.handle('booth:listPhotos', () => store.listPhotos());
  ipcMain.handle('booth:listDeliveries', () => store.listDeliveries());
}

module.exports = { registerIpc };
