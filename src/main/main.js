'use strict';

const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const { createStore } = require('./store');
const { registerIpc } = require('./ipc');
const { createKioskWindow, createAdminWindow } = require('./windows');

let store = null;
let kioskWindow = null;
let adminWindow = null;

function focusKiosk() {
  if (kioskWindow && !kioskWindow.isDestroyed()) {
    if (kioskWindow.isMinimized()) kioskWindow.restore();
    kioskWindow.focus();
  }
}

function openWindows() {
  kioskWindow = createKioskWindow();
  adminWindow = createAdminWindow();

  kioskWindow.on('closed', () => { kioskWindow = null; });
  adminWindow.on('closed', () => { adminWindow = null; });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', focusKiosk);

  app.whenReady().then(() => {
    try {
      store = createStore(path.join(app.getPath('userData'), 'booth.json'));
      registerIpc({ store });
      openWindows();
    } catch (err) {
      console.error('[photobooth] Failed to start:', err);
      app.quit();
    }
  });

  app.on('activate', () => {
    // macOS: recreate windows when the dock icon is clicked.
    if (BrowserWindow.getAllWindows().length === 0) openWindows();
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
