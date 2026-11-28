'use strict';

// Pure-Node packaging logic. Electron's nativeImage never appears here: the
// caller injects `resizeImage(filePath, { longEdge, quality })`, which returns
// either a temp file path or { path, size } (size in bytes).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const AdmZip = require('adm-zip');
const { DEFAULT_CONFIG } = require('./config');

const ZIP_FILENAME = 'photos.zip';

function deliverySettings(config) {
  const defaults = DEFAULT_CONFIG.delivery;
  const delivery = config && config.delivery && typeof config.delivery === 'object'
    ? config.delivery
    : {};
  const longEdge = Number(delivery.resizeLongEdge);
  const quality = Number(delivery.jpegQuality);
  const threshold = Number(delivery.zipThresholdBytes);
  return {
    longEdge: Number.isFinite(longEdge) && longEdge > 0 ? longEdge : defaults.resizeLongEdge,
    quality: Number.isFinite(quality) && quality > 0 ? quality : defaults.jpegQuality,
    zipThresholdBytes: Number.isFinite(threshold) && threshold >= 0
      ? threshold
      : defaults.zipThresholdBytes,
  };
}

function resizeResult(result, originalPath) {
  if (typeof result === 'string') result = { path: result };
  if (!result || typeof result !== 'object' || typeof result.path !== 'string' || !result.path) {
    throw new Error(`resizeImage did not return a temp file path for ${originalPath}`);
  }
  let size = result.size ?? result.bytes;
  if (size == null) size = fs.statSync(result.path).size;
  size = Number(size);
  if (!Number.isFinite(size) || size < 0) {
    throw new Error(`resizeImage returned an invalid size for ${originalPath}`);
  }
  return { path: result.path, size };
}

async function resizePhotos(photoPaths, config, resizeImage) {
  if (!Array.isArray(photoPaths)) throw new TypeError('photoPaths must be an array');
  if (typeof resizeImage !== 'function') throw new TypeError('resizeImage must be a function');
  const { longEdge, quality } = deliverySettings(config);

  const resized = [];
  for (const filePath of photoPaths) {
    if (typeof filePath !== 'string' || !filePath) throw new TypeError('photoPaths must contain file paths');
    const result = await resizeImage(filePath, { longEdge, quality });
    resized.push({
      filename: path.basename(filePath),
      ...resizeResult(result, filePath),
    });
  }
  return resized;
}

function uniqueEntryName(filename, used) {
  let candidate = filename;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    const ext = path.extname(filename);
    const stem = filename.slice(0, filename.length - ext.length);
    candidate = `${stem} (${suffix++})${ext}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

async function buildAttachments(photoPaths, config, resizeImage) {
  const files = await resizePhotos(photoPaths, config, resizeImage);
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  const { zipThresholdBytes } = deliverySettings(config);

  if (totalBytes <= zipThresholdBytes) {
    return {
      type: 'attachments',
      files: files.map((file) => ({ filename: file.filename, path: file.path })),
    };
  }

  const zipPath = path.join(os.tmpdir(), `photobooth-photos-${randomUUID()}.zip`);
  const zip = new AdmZip();
  const used = new Set();
  for (const file of files) {
    zip.addLocalFile(file.path, '', uniqueEntryName(file.filename, used));
  }
  zip.writeZip(zipPath);
  return {
    type: 'zip',
    files: [{ filename: ZIP_FILENAME, path: zipPath }],
  };
}

// Resized files (and the ZIP) are all temporary. `extraPaths` lets the caller
// pass the resized paths in the ZIP case, where they are not attachments.
function cleanupAttachments(result, { extraPaths = [] } = {}) {
  const paths = new Set([
    ...((result && Array.isArray(result.files)) ? result.files.map((file) => file.path) : []),
    ...extraPaths,
  ]);
  for (const filePath of paths) {
    if (typeof filePath !== 'string' || !filePath) continue;
    try {
      fs.unlinkSync(filePath);
    } catch (err) {
      // Temp files may already be gone; cleanup must never fail a delivery.
      if (!err || err.code !== 'ENOENT') {
        console.warn(`[packaging] Could not remove temp file ${filePath}: ${err && err.message}`);
      }
    }
  }
}

module.exports = {
  ZIP_FILENAME,
  deliverySettings,
  resizePhotos,
  buildAttachments,
  cleanupAttachments,
};
