'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../src/main/store');
const {
  createWatcher,
  ingestFile,
  resolveWatchedFolder,
  isImageFile,
  WATCH_OPTIONS,
} = require('../src/main/watcher');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-watcher-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, store: createStore(path.join(dir, 'booth.json')) };
}

function writeImage(dir, name, bytes) {
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, bytes);
  return filePath;
}

test('ingest hashes a photo, adds it to the store, and ignores duplicate bytes', async (t) => {
  const { dir, store } = fixture(t);
  const first = writeImage(dir, 'santa-01.jpg', Buffer.from('santa photo bytes'));

  const photo = await ingestFile(first, store);
  assert.equal(photo.filename, 'santa-01.jpg');
  assert.equal(photo.path, first);
  assert.match(photo.hash, /^[0-9a-f]{64}$/);
  assert.equal(photo.width, null);
  assert.equal(photo.height, null);
  assert.equal(photo.capturedAt, fs.statSync(first).mtime.toISOString());
  assert.equal(photo.state, 'active');

  // Same file again, and a differently named copy: neither is a new photo.
  assert.equal(await ingestFile(first, store), null);
  const copy = writeImage(dir, 'copy.jpg', Buffer.from('santa photo bytes'));
  assert.equal(await ingestFile(copy, store), null);
  assert.equal(store.listActivePhotos().length, 1);

  const other = writeImage(dir, 'santa-02.jpg', Buffer.from('different photo bytes'));
  const second = await ingestFile(other, store);
  assert.ok(second);
  assert.notEqual(second.hash, photo.hash);
  assert.equal(store.listPhotos().length, 2);
});

test('ingest reads EXIF capture time and dimensions when available', async (t) => {
  const { dir, store } = fixture(t);
  // Tiny JPEG with an APP1 EXIF segment: DateTimeOriginal 2024:12:25 09:30:00,
  // PixelXDimension 4000, PixelYDimension 3000.
  const exifJpeg = Buffer.from(
    '/9j/4QBgRXhpZgAASUkqAAgAAAABAGmHBAABAAAAGgAAAAAAAAADAAOQAgAUAAAARAAAAAKgBAABAAAAoA8AAAOgBAABAAAAuAsAAAAAAAAyMDI0OjEyOjI1IDA5OjMwOjAwAP/Z',
    'base64',
  );
  const filePath = writeImage(dir, 'exif.jpg', exifJpeg);

  const photo = await ingestFile(filePath, store);
  assert.equal(photo.width, 4000);
  assert.equal(photo.height, 3000);
  assert.ok(!Number.isNaN(Date.parse(photo.capturedAt)));
  assert.notEqual(photo.capturedAt, fs.statSync(filePath).mtime.toISOString());
});

test('watched folder resolution prefers config, then env, then ~/Pictures/Photobooth', (t) => {
  const { dir, store } = fixture(t);
  const home = path.join(dir, 'home');
  const fromConfig = path.join(dir, 'from-config');

  store.setConfig({ watchedFolder: fromConfig });
  assert.equal(resolveWatchedFolder(store, { env: {}, home }), fromConfig);
  assert.ok(fs.statSync(fromConfig).isDirectory());

  const fromEnv = path.join(dir, 'from-env');
  assert.equal(
    resolveWatchedFolder(createStore(path.join(dir, 'other.json')), {
      env: { PHOTOBOOTH_WATCH_DIR: fromEnv },
      home,
    }),
    fromEnv,
  );
  assert.ok(fs.statSync(fromEnv).isDirectory());

  const fallback = resolveWatchedFolder(createStore(path.join(dir, 'empty.json')), { env: {}, home });
  assert.equal(fallback, path.join(home, 'Pictures', 'Photobooth'));
  assert.ok(fs.statSync(fallback).isDirectory());
});

test('image extension filter accepts common photo formats', () => {
  for (const name of ['a.JPG', 'a.jpeg', 'a.png', 'a.tif', 'a.tiff', 'a.heic', 'a.webp']) {
    assert.equal(isImageFile(name), true, name);
  }
  for (const name of ['a.txt', 'a.jpg.tmp', 'a']) {
    assert.equal(isImageFile(name), false, name);
  }
});

test('watcher ingests added images, notifies, dedupes and stops cleanly', async (t) => {
  const { dir, store } = fixture(t);
  const file = writeImage(dir, 'live.jpg', Buffer.from('live photo'));
  const copy = writeImage(dir, 'live-copy.jpg', Buffer.from('live photo'));
  const handlers = {};
  let watchCalls = 0;
  let closed = false;

  const fakeWatch = (folder, options) => {
    watchCalls += 1;
    assert.equal(folder, dir);
    assert.deepEqual(options, WATCH_OPTIONS);
    return {
      on(event, handler) {
        handlers[event] = handler;
        return this;
      },
      async close() { closed = true; },
    };
  };

  const received = [];
  const watcher = createWatcher({
    folder: dir,
    store,
    watch: fakeWatch,
    onNewPhoto: (photo) => received.push(photo),
  });

  watcher.start();
  watcher.start(); // idempotent
  assert.equal(watchCalls, 1);
  assert.equal(typeof handlers.add, 'function');
  assert.equal(typeof handlers.error, 'function');

  await handlers.add(file);
  await handlers.add(copy);
  await handlers.add(path.join(dir, 'notes.txt'));

  assert.equal(received.length, 1);
  assert.equal(received[0].filename, 'live.jpg');
  assert.equal(store.listActivePhotos().length, 1);

  await watcher.stop();
  assert.equal(closed, true);
  await watcher.stop(); // idempotent
});
