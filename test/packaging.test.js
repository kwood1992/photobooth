'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { resizePhotos, buildAttachments, cleanupAttachments } = require('../src/main/packaging');

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-packaging-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fixtures(dir, names) {
  return names.map((name, index) => {
    const filePath = path.join(dir, name);
    fs.writeFileSync(filePath, `photo bytes ${index}`);
    return filePath;
  });
}

function fakeResizer(dir, sizeByPath, calls = []) {
  let counter = 0;
  return async (filePath, options) => {
    calls.push({ filePath, options });
    const output = path.join(dir, `resized-${counter++}.jpg`);
    fs.copyFileSync(filePath, output);
    return { path: output, size: sizeByPath[filePath] ?? fs.statSync(output).size };
  };
}

const config = {
  delivery: { resizeLongEdge: 1200, jpegQuality: 70, zipThresholdBytes: 1000 },
};

test('below the size threshold returns one attachment per resized photo', async (t) => {
  const dir = workspace(t);
  const sources = fixtures(dir, ['IMG_0001.JPG', 'IMG_0002.JPG', 'IMG_0003.JPG']);
  const calls = [];
  const result = await buildAttachments(
    sources,
    config,
    fakeResizer(dir, { [sources[0]]: 100, [sources[1]]: 200, [sources[2]]: 300 }, calls),
  );

  assert.equal(result.type, 'attachments');
  assert.deepEqual(result.files.map((file) => file.filename), [
    'IMG_0001.JPG', 'IMG_0002.JPG', 'IMG_0003.JPG',
  ]);
  assert.equal(result.files.length, 3);
  for (const [index, file] of result.files.entries()) {
    assert.equal(fs.readFileSync(file.path, 'utf8'), `photo bytes ${index}`);
  }
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0].options, { longEdge: 1200, quality: 70 });
});

test('above the size threshold bundles all photos into one ZIP', async (t) => {
  const dir = workspace(t);
  const sources = fixtures(dir, ['a.jpg', 'b.jpg']);
  // 600 + 600 = 1200 bytes > the 1000-byte threshold.
  const result = await buildAttachments(
    sources,
    config,
    fakeResizer(dir, { [sources[0]]: 600, [sources[1]]: 600 }),
  );

  assert.equal(result.type, 'zip');
  assert.equal(result.files.length, 1);
  assert.equal(result.files[0].filename, 'photos.zip');
  assert.ok(fs.existsSync(result.files[0].path));

  const entries = new AdmZip(result.files[0].path).getEntries();
  assert.deepEqual(entries.map((entry) => entry.entryName).sort(), ['a.jpg', 'b.jpg']);
  assert.equal(entries.length, 2);
});

test('duplicate filenames in a ZIP get unique entry names', async (t) => {
  const dir = workspace(t);
  const first = path.join(dir, 'one', 'IMG.jpg');
  const second = path.join(dir, 'two', 'IMG.jpg');
  fs.mkdirSync(path.dirname(first), { recursive: true });
  fs.mkdirSync(path.dirname(second), { recursive: true });
  fs.writeFileSync(first, 'one');
  fs.writeFileSync(second, 'two');

  const result = await buildAttachments(
    [first, second],
    { delivery: { ...config.delivery, zipThresholdBytes: 0 } },
    fakeResizer(dir, { [first]: 100, [second]: 100 }),
  );
  const names = new AdmZip(result.files[0].path).getEntries().map((entry) => entry.entryName).sort();
  assert.deepEqual(names, ['IMG (2).jpg', 'IMG.jpg']);
});

test('resizePhotos accepts a resizer that returns only a path', async (t) => {
  const dir = workspace(t);
  const [source] = fixtures(dir, ['one.jpg']);
  const resized = await resizePhotos([source], config, async () => {
    const output = path.join(dir, 'resized-only.jpg');
    fs.writeFileSync(output, '12345');
    return output;
  });

  assert.deepEqual(resized, [{ filename: 'one.jpg', path: path.join(dir, 'resized-only.jpg'), size: 5 }]);
});

test('cleanupAttachments removes temporary files and ignores missing ones', (t) => {
  const dir = workspace(t);
  const [source] = fixtures(dir, ['one.jpg']);
  const extra = path.join(dir, 'extra.jpg');
  fs.copyFileSync(source, extra);
  const result = { type: 'zip', files: [{ filename: 'photos.zip', path: source }] };

  cleanupAttachments(result, { extraPaths: [extra, path.join(dir, 'already-gone.jpg')] });
  assert.equal(fs.existsSync(source), false);
  assert.equal(fs.existsSync(extra), false);
});
