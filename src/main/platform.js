'use strict';

// Thin cross-platform shim for kiosk-only OS integration. Keeping this in one
// place makes the rest of main.js platform-agnostic.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { app, powerSaveBlocker } = require('electron');

const isMac = process.platform === 'darwin';
const isWindows = process.platform === 'win32';
const isLinux = process.platform === 'linux';

const AUTOSTART_PATH = path.join(os.homedir(), '.config', 'autostart', 'photobooth.desktop');

let powerSaveId = null;
let caffeinate = null;

// electron-builder's Windows portable target injects this at launch. Redirect
// userData next to the exe so config, the photo index and the email outbox
// travel with the portable app instead of being stranded in %APPDATA%.
function isPortable() {
  return Boolean(process.env.PORTABLE_EXECUTABLE_DIR);
}

function setupPortableMode() {
  if (!isPortable()) return null;
  const userData = path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'photobooth-data');
  try {
    fs.mkdirSync(userData, { recursive: true });
    app.setPath('userData', userData);
    return userData;
  } catch (err) {
    console.warn(`[photobooth] Could not enable portable data storage: ${err.message}`);
    return null;
  }
}

function hideDockAndMenuBar() {
  if (!isMac || !app.dock) return;
  // Hiding the Dock also stops the usual ⌘Tab app switching on macOS. That is
  // acceptable here: this is a soft kiosk, not a security boundary.
  try {
    app.dock.hide();
  } catch (err) {
    console.warn(`[photobooth] Could not hide dock: ${err.message}`);
  }
}

function desktopEntry() {
  // Desktop Entry spec quotes values containing spaces; JSON.stringify gives
  // us a correctly escaped, double-quoted Exec value.
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Photobooth',
    `Exec=${JSON.stringify(app.getPath('exe'))}`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
}

function setAutoLaunch(enabled) {
  // A portable exe is extracted to a different temp folder on each launch, so
  // a login item would point at a stale path. Skip it rather than break login.
  if (isPortable()) {
    console.warn('[photobooth] Auto-launch is unavailable in portable mode; skipped.');
    return;
  }

  if (isMac || isWindows) {
    try {
      app.setLoginItemSettings({ openAtLogin: Boolean(enabled), openAsHidden: true });
    } catch (err) {
      console.warn(`[photobooth] Could not set login item: ${err.message}`);
    }
    return;
  }

  if (!isLinux) return; // Best effort: no autostart convention on other platforms.
  try {
    if (enabled) {
      fs.mkdirSync(path.dirname(AUTOSTART_PATH), { recursive: true });
      fs.writeFileSync(AUTOSTART_PATH, desktopEntry(), 'utf8');
    } else {
      fs.rmSync(AUTOSTART_PATH, { force: true });
    }
  } catch (err) {
    console.warn(`[photobooth] Could not update autostart entry: ${err.message}`);
  }
}

function startKeepAwake() {
  if (powerSaveId === null || !powerSaveBlocker.isStarted(powerSaveId)) {
    try {
      powerSaveId = powerSaveBlocker.start('prevent-display-sleep');
    } catch (err) {
      console.warn(`[photobooth] Could not start power save blocker: ${err.message}`);
      powerSaveId = null;
    }
  }

  // Electron's blocker covers macOS idle/display sleep; caffeinate -di also
  // keeps the process active when the display is already awake.
  if (isMac && !caffeinate) {
    try {
      const child = spawn('caffeinate', ['-di'], { detached: true, stdio: 'ignore' });
      child.on('error', (err) => {
        console.warn(`[photobooth] caffeinate failed: ${err.message}`);
        if (caffeinate === child) caffeinate = null;
      });
      child.unref();
      caffeinate = child;
    } catch (err) {
      console.warn(`[photobooth] Could not start caffeinate: ${err.message}`);
      caffeinate = null;
    }
  }
}

function stopKeepAwake() {
  if (powerSaveId !== null) {
    try {
      if (powerSaveBlocker.isStarted(powerSaveId)) powerSaveBlocker.stop(powerSaveId);
    } catch (err) {
      console.warn(`[photobooth] Could not stop power save blocker: ${err.message}`);
    }
    powerSaveId = null;
  }
  if (caffeinate) {
    const child = caffeinate;
    caffeinate = null;
    try {
      child.kill();
    } catch (err) {
      console.warn(`[photobooth] Could not stop caffeinate: ${err.message}`);
    }
  }
}

module.exports = {
  isMac,
  isWindows,
  isLinux,
  isPortable,
  setupPortableMode,
  hideDockAndMenuBar,
  setAutoLaunch,
  startKeepAwake,
  stopKeepAwake,
};
