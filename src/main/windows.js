'use strict';

const path = require('node:path');
const { BrowserWindow } = require('electron');

const PRELOAD_PATH = path.join(__dirname, '..', 'preload', 'preload.js');
const KIOSK_HTML = path.join(__dirname, '..', 'renderer', 'kiosk', 'index.html');
const ADMIN_HTML = path.join(__dirname, '..', 'renderer', 'admin', 'index.html');

// macOS starts an asynchronous fullscreen transition when kiosk is entered.
// Give the window a moment to land on screen before asking macOS to kiosk it;
// entering during the same tick as window creation can leave a black menu bar
// with no visible kiosk (especially on the first-run setup path).
const MAC_KIOSK_DELAY_MS = 100;

// Accepts either a screen display ({ bounds, workArea, id }) or a plain
// bounds object ({ x, y, width, height }) so the kiosk can be placed on a
// chosen monitor before it goes fullscreen.
function kioskBounds(target) {
  if (!target) return null;
  const bounds = target.workArea || target.bounds || target;
  if (!bounds) return null;
  const { x, y, width, height } = bounds;
  if (![x, y, width, height].every((value) => typeof value === 'number')) return null;
  return { x, y, width, height };
}

function createKioskWindow(targetDisplay, {
  platform = process.platform,
  BrowserWindow: WindowClass = BrowserWindow,
  schedule = setTimeout,
} = {}) {
  const bounds = kioskBounds(targetDisplay);
  const isMac = platform === 'darwin';
  const win = new WindowClass({
    ...(bounds || {}),
    // On macOS, kiosk performs its own fullscreen transition. Setting both
    // flags at construction queues two transitions and can strand the window
    // off the active Space.
    ...(isMac ? { show: false } : { fullscreen: true, kiosk: true }),
    frame: false,
    autoHideMenuBar: true,
    // Keep the kiosk out of the Mission Control overview. Mission Control
    // itself is a system gesture; Electron cannot disable it.
    hiddenInMissionControl: true,
    backgroundColor: '#101522',
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (isMac) {
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      win.show();
      win.focus();
      schedule(() => {
        if (win.isDestroyed()) return;
        win.setKiosk(true);
        win.focus();
      }, MAC_KIOSK_DELAY_MS);
    });
    // The fullscreen transition is async; refocus once it has completed.
    win.once('enter-full-screen', () => {
      if (!win.isDestroyed()) win.focus();
    });
  }

  win.loadFile(KIOSK_HTML);
  return win;
}

function createAdminWindow({
  platform = process.platform,
  BrowserWindow: WindowClass = BrowserWindow,
} = {}) {
  const isMac = platform === 'darwin';
  const win = new WindowClass({
    width: 1100,
    height: 760,
    title: 'Photobooth Admin',
    // Show explicitly once the page is ready so the window cannot be created
    // on a different Space and stay invisible behind the fullscreen kiosk.
    show: false,
    fullscreenable: false,
    // The kiosk is fullscreen; the admin window must be able to sit above it.
    alwaysOnTop: true,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (isMac) {
    // Float above the kiosk's fullscreen Space and follow the user if they
    // switch Spaces. skipTransformProcessType avoids Electron toggling the
    // process back to a regular app (which would reveal the Dock and menu bar).
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
  }

  win.once('ready-to-show', () => {
    win.show();
    win.focus();
  });
  win.loadFile(ADMIN_HTML);
  return win;
}

module.exports = { createKioskWindow, createAdminWindow };
