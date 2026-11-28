'use strict';

const path = require('node:path');
const { BrowserWindow } = require('electron');

const PRELOAD_PATH = path.join(__dirname, '..', 'preload', 'preload.js');
const KIOSK_HTML = path.join(__dirname, '..', 'renderer', 'kiosk', 'index.html');
const ADMIN_HTML = path.join(__dirname, '..', 'renderer', 'admin', 'index.html');

function createKioskWindow() {
  const win = new BrowserWindow({
    fullscreen: true,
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
