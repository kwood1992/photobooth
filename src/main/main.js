'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomUUID } = require('node:crypto');
const { app, BrowserWindow, globalShortcut, net, nativeImage, protocol, safeStorage, screen, shell } = require('electron');
const { createStore } = require('./store');
const { getEffectiveConfig, isConfigured } = require('./config');
const { registerIpc } = require('./ipc');
const { createOutbox } = require('./outbox');
const { buildAttachments, cleanupAttachments } = require('./packaging');
const { buildTransport, renderEmailBody, resolveSmtp, sendMessage, sendTestEmail } = require('./email');
const { createWatcher, resolveWatchedFolder } = require('./watcher');
const { createOAuthStore } = require('./oauth-store');
const { createOAuthManager } = require('./oauth-manager');
const { createKioskWindow, createAdminWindow } = require('./windows');
const { completeSetup } = require('./setup');
const {
  setupPortableMode,
  setAutoLaunch,
  startKeepAwake,
  stopKeepAwake,
} = require('./platform');

// Portable Windows builds keep their data beside the exe. Must run before the
// store is created in whenReady().
setupPortableMode();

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
let outbox = null;
let oauthManager = null;
let kioskStarted = false;
let registeredShortcut = null;

// macOS Mission Control has no public per-app off switch. Claiming its default
// keyboard shortcuts is best effort: registration fails on some systems, and
// trackpad gestures are always handled by the OS, not by Electron.
const MISSION_CONTROL_SHORTCUTS = [
  'F3',
  'Control+Up',
  'Control+Down',
  'Control+Left',
  'Control+Right',
];
const claimedMissionControlShortcuts = new Set();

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
  if (!window.isVisible()) window.show();
  window.focus();
  // Bring the app itself forward too. Without this the admin window can be
  // created on another Space and only become visible after the user swipes.
  if (process.platform === 'darwin' && typeof app.focus === 'function') {
    try {
      app.focus({ steal: true });
    } catch (err) {
      console.warn(`[photobooth] Could not focus app: ${err.message}`);
    }
  }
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
  adminWindow.once('ready-to-show', () => focusWindow(adminWindow));
}

function claimMissionControlShortcuts() {
  if (process.platform !== 'darwin') return;
  // Swallow the shortcut and keep the kiosk in front, but never steal focus
  // away from an open admin window.
  const swallow = () => {
    if (!adminWindow) focusKiosk();
  };
  for (const shortcut of MISSION_CONTROL_SHORTCUTS) {
    if (claimedMissionControlShortcuts.has(shortcut)) continue;
    try {
      if (globalShortcut.register(shortcut, swallow)) {
        claimedMissionControlShortcuts.add(shortcut);
      } else {
        console.warn(`[photobooth] Could not claim ${shortcut}; Mission Control may still open.`);
      }
    } catch (err) {
      console.warn(`[photobooth] Could not claim ${shortcut}: ${err.message}`);
    }
  }
}

function releaseMissionControlShortcuts() {
  for (const shortcut of claimedMissionControlShortcuts) {
    try {
      globalShortcut.unregister(shortcut);
    } catch (err) {
      console.warn(`[photobooth] Could not release ${shortcut}: ${err.message}`);
    }
  }
  claimedMissionControlShortcuts.clear();
}

// Destroy rather than hide: a hidden admin window still shows up in Alt+Tab
// and the macOS app switcher, which would let guests reach the PIN gate.
function closeAdmin() {
  if (!adminWindow || adminWindow.isDestroyed()) return;
  const win = adminWindow;
  adminWindow = null;
  win.destroy();
  focusKiosk();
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
  kioskWindow.on('closed', () => {
    kioskWindow = null;
    releaseMissionControlShortcuts();
  });
  // Native kiosk mode hides the Dock and menu bar itself; hiding the Dock
  // manually changes the macOS activation policy mid-transition and can leave
  // the menu bar black with no visible kiosk window. Mission Control has no
  // per-app off switch, so its shortcuts are claimed best-effort instead.
  claimMissionControlShortcuts();
  startKeepAwake();
  startWatcher();
  startOutbox();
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
  return completeSetup({
    configured: Boolean(store && isConfigured(getEffectiveConfig(store))),
    startKiosk,
    closeAdmin,
  });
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

// Electron's built-in nativeImage is the only resizer. The pure modules take
// this function by injection, so they stay runnable under plain node:test.
async function resizeImage(filePath, { longEdge, quality } = {}) {
  const image = nativeImage.createFromPath(filePath);
  if (image.isEmpty()) throw new Error(`Could not read image: ${filePath}`);
  const { width: originalWidth, height: originalHeight } = image.getSize();
  if (!originalWidth || !originalHeight) throw new Error(`Image has no dimensions: ${filePath}`);

  const scale = Math.min(1, longEdge / Math.max(originalWidth, originalHeight));
  const width = Math.max(1, Math.round(originalWidth * scale));
  const height = Math.max(1, Math.round(originalHeight * scale));
  const jpeg = image.resize({ width, height, quality }).toJPEG(quality);
  const tempPath = path.join(app.getPath('temp'), `photobooth-resized-${randomUUID()}.jpg`);
  await fs.promises.writeFile(tempPath, jpeg);
  return { path: tempPath, size: jpeg.length };
}

// Config is re-read for every delivery so admin SMTP/resize changes take
// effect without an app restart.
function createDeliverySender() {
  return async (delivery) => {
    const config = await (oauthManager
      ? oauthManager.prepare(getEffectiveConfig(store))
      : getEffectiveConfig(store));
    const smtp = resolveSmtp(config);
    if (!smtp.host) throw new Error('SMTP host is not configured');

    // Admin test emails carry no photos; send them with the configured
    // template through the same transport so outbox results stay accurate.
    if (delivery.kind === 'test') {
      await sendTestEmail(config, delivery.email);
      return;
    }

    const photoPaths = delivery.photoIds
      .map((id) => store.getPhoto(id))
      .filter(Boolean)
      .map((photo) => photo.path);
    if (photoPaths.length === 0) throw new Error('No photos found for this delivery');

    const resizedPaths = [];
    let bundle = null;
    try {
      bundle = await buildAttachments(photoPaths, config, async (filePath, options) => {
        const resized = await resizeImage(filePath, options);
        resizedPaths.push(resized.path);
        return resized;
      });

      const fromAddress = smtp.fromAddress || smtp.user;
      const from = fromAddress
        ? { name: smtp.fromName || undefined, address: fromAddress }
        : undefined;
      const vars = {
        email: delivery.email,
        // The kiosk does not capture a guest name, so this token stays empty.
        name: '',
        photoCount: photoPaths.length,
        count: photoPaths.length,
        date: new Date().toLocaleDateString(),
      };
      await sendMessage(buildTransport(config), {
        from,
        to: delivery.email,
        subject: config.email.subject,
        ...renderEmailBody(config, vars),
        attachments: bundle.files.map((file) => ({ filename: file.filename, path: file.path })),
      });
    } finally {
      cleanupAttachments(bundle, { extraPaths: resizedPaths });
    }
  };
}

function startOutbox() {
  if (outbox) return outbox;
  outbox = createOutbox({
    store,
    sendDelivery: createDeliverySender(),
    logger: console,
    retryDelaysMs: () => (getEffectiveConfig(store).outbox.retryDelaysMinutes || [])
      .map((minutes) => Number(minutes) * 60 * 1000),
    rateLimitFallbackMs: () => Number(getEffectiveConfig(store).outbox.rateLimitFallbackMinutes) * 60 * 1000,
  });
  const started = outbox.start();
  if (started && typeof started.catch === 'function') {
    started.catch((err) => console.warn(`[photobooth] Outbox flush failed: ${err.message}`));
  }
  return outbox;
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
      oauthManager = createOAuthManager({
        store,
        oauthStore: createOAuthStore({
          filePath: path.join(app.getPath('userData'), 'oauth-tokens.json'),
          safeStorage,
        }),
        openExternal: (url) => shell.openExternal(url),
        onConfigChanged: handleConfigChanged,
      });
      registerIpc({
        store,
        userDataDir: app.getPath('userData'),
        onSetupComplete: finishSetup,
        onConfigChanged: handleConfigChanged,
        // The outbox only exists once the kiosk has started; flushing before
        // then is a harmless no-op.
        flushOutbox: () => (outbox ? outbox.flush() : Promise.resolve()),
        openAdmin,
        closeAdmin,
        quitApp: () => app.quit(),
        microsoft: oauthManager,
        prepareConfig: (config) => (oauthManager ? oauthManager.prepare(config) : config),
        getFolderDialogParent: () => adminWindow,
      });
      registerPhotoProtocol();
      registerAdminShortcut();
      setAutoLaunch(getEffectiveConfig(store).kiosk.autoLaunch);
      if (configured()) startKiosk();
      else openAdmin();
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
    focusKiosk();
  });
}

app.on('before-quit', () => {
  if (watcher) watcher.stop();
  watcher = null;
});

app.on('will-quit', () => {
  if (outbox) outbox.stop();
  outbox = null;
  releaseMissionControlShortcuts();
  globalShortcut.unregisterAll();
  registeredShortcut = null;
  stopKeepAwake();
});

app.on('window-all-closed', () => {
  // Keep the process alive during first-run setup so the shortcut and setup
  // window can be reopened before a PIN exists.
  if (process.platform !== 'darwin' && configured()) app.quit();
});
