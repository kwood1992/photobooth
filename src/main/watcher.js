'use strict';

// Pure-Node folder watcher + ingest: no Electron imports so it can be tested
// with node:test. chokidar and exifr are both pure JS (no native modules).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const chokidar = require('chokidar');
const exifr = require('exifr');

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.tif', '.tiff', '.heic', '.webp']);

const WATCH_OPTIONS = {
  awaitWriteFinish: { stabilityThreshold: 1500, pollInterval: 100 },
};

const EXIF_TAGS = [
  'DateTimeOriginal',
  'CreateDate',
  'ExifDateTimeOriginal',
  'ExifImageWidth',
  'ExifImageHeight',
  'ImageWidth',
  'ImageHeight',
  'PixelXDimension',
  'PixelYDimension',
];

function isImageFile(filePath) {
  return IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function firstNonEmpty(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

// Configured folder > environment variable > ~/Pictures/Photobooth.
function resolveWatchedFolder(store, { env = process.env, home = os.homedir() } = {}) {
  const configured = store && typeof store.getConfig === 'function'
    ? store.getConfig().watchedFolder
    : null;
  const folder = firstNonEmpty(configured, env.PHOTOBOOTH_WATCH_DIR)
    ?? path.join(home, 'Pictures', 'Photobooth');
  fs.mkdirSync(folder, { recursive: true });
  return folder;
}

async function hashFile(filePath) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

function toIso(value) {
  if (value == null) return null;
  let date;
  if (value instanceof Date) {
    date = value;
  } else if (typeof value === 'string') {
    // EXIF dates look like "2026:11:28 10:00:00".
    date = new Date(value.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3'));
  } else if (typeof value === 'number') {
    date = new Date(value);
  }
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function dimension(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : null;
}

function firstDimension(...values) {
  for (const value of values) {
    const found = dimension(value);
    if (found != null) return found;
  }
  return null;
}

// EXIF is best effort: cameras, screenshots and non-EXIF formats may give us
// nothing, in which case we fall back to the file mtime and unknown dimensions.
async function readPhotoMetadata(filePath) {
  const stat = await fs.promises.stat(filePath);
  let tags = {};
  try {
    tags = (await exifr.parse(filePath, { pick: EXIF_TAGS })) || {};
  } catch (err) {
    // Some files are not really images (or have corrupt metadata); ignore.
  }

  return {
    capturedAt: toIso(tags.DateTimeOriginal ?? tags.CreateDate ?? tags.ExifDateTimeOriginal)
      ?? stat.mtime.toISOString(),
    width: firstDimension(tags.ExifImageWidth, tags.ImageWidth, tags.PixelXDimension),
    height: firstDimension(tags.ExifImageHeight, tags.ImageHeight, tags.PixelYDimension),
  };
}

// One ingester per store keeps a small in-flight set so two 'add' events for
// the same bytes can't both pass the dedupe check before either is saved.
function createIngester(store) {
  if (!store || typeof store.addPhoto !== 'function' || typeof store.listPhotos !== 'function') {
    throw new TypeError('createIngester requires a store');
  }
  const inFlight = new Set();

  async function ingest(inputPath) {
    const filePath = path.resolve(inputPath);
    const hash = await hashFile(filePath);
    if (inFlight.has(hash)) return null;
    inFlight.add(hash);

    try {
      // Check every state, not just active: a previously claimed/expired photo
      // with the same bytes must not be duplicated when the file reappears.
      if (store.listPhotos().some((photo) => photo.hash === hash)) return null;

      const metadata = await readPhotoMetadata(filePath);
      return store.addPhoto({
        filename: path.basename(filePath),
        path: filePath,
        hash,
        ...metadata,
      });
    } finally {
      inFlight.delete(hash);
    }
  }

  return { ingest };
}

async function ingestFile(filePath, store) {
  return createIngester(store).ingest(filePath);
}

function createWatcher({
  folder,
  store,
  onNewPhoto = () => {},
  watch = chokidar.watch,
} = {}) {
  if (typeof folder !== 'string' || !folder.trim()) {
    throw new TypeError('createWatcher requires a folder');
  }
  const watchedFolder = path.resolve(folder);
  const ingester = createIngester(store);
  const pendingPaths = new Set();
  let watcher = null;

  async function handleAdd(filePath) {
    if (!isImageFile(filePath) || pendingPaths.has(filePath)) return;
    pendingPaths.add(filePath);
    try {
      const photo = await ingester.ingest(filePath);
      if (photo) onNewPhoto(photo);
    } catch (err) {
      console.warn(`[watcher] Could not ingest ${filePath}: ${err.message}`);
    } finally {
      pendingPaths.delete(filePath);
    }
  }

  return {
    start() {
      if (watcher) return watcher;
      fs.mkdirSync(watchedFolder, { recursive: true });
      watcher = watch(watchedFolder, WATCH_OPTIONS);
      // Return the promise so injected watchers (tests) can await ingest.
      watcher.on('add', (filePath) => handleAdd(filePath));
      watcher.on('error', (err) => console.warn(`[watcher] Watch error: ${err.message}`));
      return watcher;
    },

    stop() {
      if (!watcher) return Promise.resolve();
      const current = watcher;
      watcher = null;
      return current.close();
    },
  };
}

module.exports = {
  createWatcher,
  createIngester,
  ingestFile,
  resolveWatchedFolder,
  isImageFile,
  hashFile,
  IMAGE_EXTENSIONS,
  WATCH_OPTIONS,
};
