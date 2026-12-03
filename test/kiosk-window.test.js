'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// windows.js imports BrowserWindow at load time; stub it before requiring.
const browserWindows = [];
class FakeBrowserWindow {
  constructor(options) {
    this.options = options;
    this.listeners = new Map();
    this.calls = [];
    this.destroyed = false;
    browserWindows.push(this);
  }

  once(event, handler) {
    this.listeners.set(event, handler);
  }

  emit(event) {
    const handler = this.listeners.get(event);
    if (handler) handler();
  }

  loadFile(file) {
    this.calls.push(`loadFile:${file}`);
  }

  isDestroyed() {
    return this.destroyed;
  }

  show() {
    this.calls.push('show');
  }

  focus() {
    this.calls.push('focus');
  }

  setKiosk(flag) {
    this.calls.push(`setKiosk:${flag}`);
  }

  setAlwaysOnTop(flag, level) {
    this.calls.push(`setAlwaysOnTop:${flag}:${level || ''}`);
  }

  setVisibleOnAllWorkspaces(visible, options) {
    this.calls.push(`setVisibleOnAllWorkspaces:${visible}:${JSON.stringify(options || {})}`);
  }
}

const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'electron') return { BrowserWindow: FakeBrowserWindow };
  return originalLoad.call(this, request, parent, isMain);
};
let windows;
try {
  windows = require('../src/main/windows');
} finally {
  Module._load = originalLoad;
}

function reset() {
  browserWindows.length = 0;
}

test('non-Mac kiosk keeps the original construction-time fullscreen flags', () => {
  reset();
  const display = { bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
  const win = windows.createKioskWindow(display, { platform: 'win32' });

  assert.equal(win.options.fullscreen, true);
  assert.equal(win.options.kiosk, true);
  assert.equal(win.options.x, 0);
  assert.equal(win.options.width, 1920);
  assert.ok(win.calls.some((call) => call.startsWith('loadFile:')));
});

test('macOS waits for the window to be ready before entering kiosk', () => {
  reset();
  const scheduled = [];
  const win = windows.createKioskWindow(null, {
    platform: 'darwin',
    schedule: (callback, delay) => scheduled.push({ callback, delay }),
  });

  // Kiosk owns the fullscreen transition; the window starts hidden.
  assert.equal(win.options.fullscreen, undefined);
  assert.equal(win.options.kiosk, undefined);
  assert.equal(win.options.show, false);
  assert.ok(win.listeners.has('ready-to-show'));
  assert.ok(win.listeners.has('enter-full-screen'));

  win.emit('ready-to-show');
  assert.ok(win.calls.includes('show'));
  assert.ok(win.calls.includes('focus'));
  assert.ok(win.calls.some((call) => call.startsWith('loadFile:')));
  assert.equal(scheduled.length, 1);
  assert.ok(scheduled[0].delay > 0);

  scheduled[0].callback();
  assert.ok(win.calls.includes('setKiosk:true'));

  // The fullscreen transition is async; refocus when it completes.
  win.emit('enter-full-screen');
  assert.equal(win.calls.filter((call) => call === 'focus').length, 3);
});

test('macOS never kiosks a window destroyed before the delayed transition', () => {
  reset();
  const scheduled = [];
  const win = windows.createKioskWindow(null, {
    platform: 'darwin',
    schedule: (callback) => scheduled.push(callback),
  });

  win.emit('ready-to-show');
  win.destroyed = true;
  scheduled[0]();

  assert.ok(!win.calls.includes('setKiosk:true'));
});

test('invalid bounds fall back to Electron defaults', () => {
  reset();
  const win = windows.createKioskWindow({ workArea: { x: 'x', y: 0, width: 1, height: 1 } }, {
    platform: 'win32',
  });
  assert.equal(win.options.x, undefined);
});

test('macOS admin window stays hidden until ready and floats above the kiosk', () => {
  reset();
  const win = windows.createAdminWindow({ platform: 'darwin' });

  // Created hidden so it cannot appear on a different Space and be missed.
  assert.equal(win.options.show, false);
  assert.equal(win.options.alwaysOnTop, true);
  assert.equal(win.options.fullscreenable, false);
  assert.ok(win.calls.includes('setAlwaysOnTop:true:screen-saver'));
  assert.ok(win.calls.some((call) => call.startsWith('setVisibleOnAllWorkspaces:true:')));
  assert.ok(!win.calls.includes('show'));

  win.emit('ready-to-show');
  assert.ok(win.calls.includes('show'));
  assert.ok(win.calls.includes('focus'));
});

test('non-Mac admin window skips the macOS Space options', () => {
  reset();
  const win = windows.createAdminWindow({ platform: 'win32' });

  assert.ok(!win.calls.some((call) => call.startsWith('setAlwaysOnTop')));
  assert.ok(!win.calls.some((call) => call.startsWith('setVisibleOnAllWorkspaces')));
});
