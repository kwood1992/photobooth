'use strict';

const path = require('node:path');
const { BrowserWindow } = require('electron');

const PRELOAD_PATH = path.join(__dirname, '..', 'preload', 'preload.js');
const KIOSK_HTML = path.join(__dirname, '..', 'renderer', 'kiosk', 'index.html');
const ADMIN_HTML = path.join(__dirname, '..', 'renderer', 'admin', 'index.html');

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

function createKioskWindow(targetDisplay) {
  const bounds = kioskBounds(targetDisplay);
  const win = new BrowserWindow({
    ...(bounds || {}),
    fullscreen: true,
    kiosk: true,
    frame: false,
    autoHideMenuBar: true,
    backgroundColor: '#101522',
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(KIOSK_HTML);
  return win;
}

function createAdminWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 760,
    title: 'Photobooth Admin',
    // The kiosk is fullscreen; the admin window must be able to sit above it.
    alwaysOnTop: true,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(ADMIN_HTML);
  return win;
}

module.exports = { createKioskWindow, createAdminWindow };
