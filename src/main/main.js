'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, globalShortcut, net, protocol, screen } = require('electron');
const { createStore } = require('./store');
const { getEffectiveConfig, isConfigured } = require('./config');
const { registerIpc } = require('./ipc');
const { createWatcher, resolveWatchedFolder } = require('./watcher');
const { createKioskWindow, createAdminWindow } = require('./windows');
const {
  hideDockAndMenuBar,
  setAutoLaunch,
  startKeepAwake,
  stopKeepAwake,
} = require('./platform');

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
let kioskStarted = false;
let registeredShortcut = null;

// Soft kiosk: intercept exit-style shortcuts only in the kiosk window. The
// admin window (and its ⌥⌘A shortcut) stays fully functional. OS-level key
// combinations such as macOS ⌘Tab may still be claimed by the window manager;
// native kiosk mode and a hidden Dock are the first line of defence there.
const KIOSK_BLOCKED_KEYS = new Set(['q', 'w', 'tab', 'keyq', 'keyw']);

function blockKioskShortcuts(window) {
  window.webContents.on('before-input-event', (event, input) => {
    if (!input.meta && !input.control) return;
    const key = String(input.key || '').toLowerCase();
    const code = String(input.code || '').toLowerCase();
    if (KIOSK_BLOCKED_KEYS.has(key) || KIOSK_BLOCKED_KEYS.has(code)) event.preventDefault();
  });
}

// `display` is stored as a string (display.id is numeric on every platform).
// Unknown ids fall back to the primary display.
function resolveKioskDisplay(config) {
  const target = config && config.display;
  if (target && target !== 'primary') {
    const match = screen.getAllDisplays().find((display) => String(display.id) === String(target));
    if (match) return match;
  }
  return screen.getPrimaryDisplay();
}

function focusWindow(window) {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.focus();
}

function focusKiosk() {
  focusWindow(kioskWindow);
}

function openAdmin() {
  if (adminWindow && !adminWindow.isDestroyed()) {
    focusWindow(adminWindow);
    return;
  }
  adminWindow = createAdminWindow();
  adminWindow.on('closed', () => { adminWindow = null; });
}

// On a fresh install the kiosk is not created at all; the admin setup screen
// owns the first-run flow and tells us when it is safe to start.
function startKiosk() {
  if (kioskWindow && !kioskWindow.isDestroyed()) {
    focusKiosk();
    return;
  }
  kioskStarted = true;
  kioskWindow = createKioskWindow(resolveKioskDisplay(getEffectiveConfig(store)));
  blockKioskShortcuts(kioskWindow);
  kioskWindow.on('closed', () => { kioskWindow = null; });
  hideDockAndMenuBar();
  startKeepAwake();
  startWatcher();
  focusKiosk();
}

function configured() {
  return Boolean(store && isConfigured(getEffectiveConfig(store)));
}

function registerAdminShortcut() {
  const shortcut = getEffectiveConfig(store).kiosk.adminShortcut || 'Alt+Command+A';
  if (registeredShortcut === shortcut && globalShortcut.isRegistered(shortcut)) return;
  if (registeredShortcut) {
    try {
      globalShortcut.unregister(registeredShortcut);
    } catch (err) {
      console.warn(`[photobooth] Could not unregister ${registeredShortcut}: ${err.message}`);
    }
  }
  registeredShortcut = null;
  try {
    if (globalShortcut.isRegistered(shortcut)) globalShortcut.unregister(shortcut);
    if (globalShortcut.register(shortcut, openAdmin)) {
      registeredShortcut = shortcut;
    } else {
      console.warn(`[photobooth] Could not register admin shortcut: ${shortcut}`);
    }
  } catch (err) {
    console.warn(`[photobooth] Could not register admin shortcut ${shortcut}: ${err.message}`);
  }
}

function handleConfigChanged(next, previous) {
  if (next.kiosk.adminShortcut !== previous.kiosk.adminShortcut) registerAdminShortcut();
  if (next.kiosk.autoLaunch !== previous.kiosk.autoLaunch) setAutoLaunch(next.kiosk.autoLaunch);
  if (next.watchedFolder !== previous.watchedFolder && kioskStarted) restartWatcher();
}

function finishSetup() {
  if (!store || !isConfigured(getEffectiveConfig(store))) return false;
  startKiosk();
  return true;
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
  if (watcher) return;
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

function restartWatcher() {
  const current = watcher;
  watcher = null;
  if (current) {
    Promise.resolve(current.stop()).catch((err) => {
      console.warn(`[photobooth] Could not stop watcher: ${err.message}`);
    });
  }
  startWatcher();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    focusKiosk();
    if (!kioskWindow) openAdmin();
  });

  app.whenReady().then(() => {
    try {
      store = createStore(path.join(app.getPath('userData'), 'booth.json'));
      registerIpc({
        store,
        onSetupComplete: finishSetup,
        onConfigChanged: handleConfigChanged,
      });
      registerPhotoProtocol();
      registerAdminShortcut();
      setAutoLaunch(getEffectiveConfig(store).kiosk.autoLaunch);
      openAdmin();
      if (configured()) startKiosk();
    } catch (err) {
      console.error('[photobooth] Failed to start:', err);
      app.quit();
    }
  });

  app.on('activate', () => {
    // macOS: recreate windows when the dock icon is clicked.
    if (!configured()) {
      openAdmin();
      return;
    }
    if (!kioskWindow) startKiosk();
    openAdmin();
  });
}

app.on('before-quit', () => {
  if (watcher) watcher.stop();
  watcher = null;
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  registeredShortcut = null;
  stopKeepAwake();
});

app.on('window-all-closed', () => {
  // Keep the process alive during first-run setup so the shortcut and setup
  // window can be reopened before a PIN exists.
  if (process.platform !== 'darwin' && configured()) app.quit();
});
