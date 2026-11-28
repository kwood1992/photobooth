'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

// platform.js imports Electron at load time; stub just the pieces it uses.
const setPathCalls = [];
const fakeElectron = {
  app: {
    setPath: (name, value) => setPathCalls.push([name, value]),
    getPath: (name) => path.join(os.tmpdir(), `fake-${name}`),
    setLoginItemSettings() {},
    dock: { hide() {} },
  },
  powerSaveBlocker: {
    start: () => 1,
    stop() {},
    isStarted: () => true,
  },
};

const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'electron') return fakeElectron;
  return originalLoad.call(this, request, parent, isMain);
};
let platform;
try {
  platform = require('../src/main/platform');
} finally {
  Module._load = originalLoad;
}

test('portable mode redirects userData beside the executable', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-portable-'));
  t.after(() => {
    delete process.env.PORTABLE_EXECUTABLE_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.env.PORTABLE_EXECUTABLE_DIR = dir;

  assert.equal(platform.isPortable(), true);
  const userData = platform.setupPortableMode();
  assert.equal(userData, path.join(dir, 'photobooth-data'));
  assert.ok(fs.statSync(userData).isDirectory());
  assert.deepEqual(setPathCalls.at(-1), ['userData', userData]);
});

test('normal builds leave userData untouched', () => {
  delete process.env.PORTABLE_EXECUTABLE_DIR;
  assert.equal(platform.isPortable(), false);
  assert.equal(platform.setupPortableMode(), null);
});
