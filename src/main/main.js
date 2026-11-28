'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, net, protocol } = require('electron');
const { createStore } = require('./store');
const { registerIpc } = require('./ipc');
const { createWatcher, resolveWatchedFolder } = require('./watcher');
const { createKioskWindow, createAdminWindow } = require('./windows');

// Must be called before app.whenReady(). A privileged, standard scheme lets
// the sandboxed renderer use <img src="photobooth://photo/<id>"> while still
// keeping webSecurity and nodeIntegration enabled defaults intact.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'photobooth',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

let store = null;
let kioskWindow = null;
let adminWindow = null;
let watcher = null;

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

// Maps photobooth://photo/<id> to the file recorded in the store. The id is
// looked up rather than used as a path, so renderer input cannot traverse disk.
function registerPhotoProtocol() {
  protocol.handle('photobooth', async (request) => {
    try {
      const url = new URL(request.url);
      const segments = url.pathname.split('/').filter(Boolean);
      const id = segments.length ? decodeURIComponent(segments[segments.length - 1]) : '';
      const photo = id ? store.getPhoto(id) : null;
      if (!photo || !fs.existsSync(photo.path)) {
        return new Response('Photo not found', { status: 404 });
      }
      return await net.fetch(pathToFileURL(photo.path).toString());
    } catch (err) {
      console.warn(`[photobooth] Could not serve ${request.url}: ${err.message}`);
      return new Response('Bad request', { status: 400 });
    }
  });
}

function startWatcher() {
  const folder = resolveWatchedFolder(store);
  watcher = createWatcher({
    folder,
    store,
    onNewPhoto(photo) {
      if (kioskWindow && !kioskWindow.isDestroyed()) {
        kioskWindow.webContents.send('photos:added', photo);
      }
    },
  });
  watcher.start();
  console.log(`[photobooth] Watching ${folder}`);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', focusKiosk);

  app.whenReady().then(() => {
    try {
      store = createStore(path.join(app.getPath('userData'), 'booth.json'));
      registerIpc({ store });
      registerPhotoProtocol();
      openWindows();
      startWatcher();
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

app.on('before-quit', () => {
  if (watcher) watcher.stop();
  watcher = null;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
