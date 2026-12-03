'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  newestFirst,
  isValidEmail,
  normalizeDeliveryInput,
  createDelivery,
  createHandlers,
  chooseFolder,
  applyConsentKeywords,
} = require('../src/main/ipc');
const { createStore } = require('../src/main/store');

function storePath(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-ipc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'booth.json');
}

test('newestFirst sorts by capturedAt, falling back to createdAt', () => {
  const photos = [
    { id: 'old', capturedAt: '2026-11-27T09:00:00.000Z', createdAt: '2026-11-28T09:00:00.000Z' },
    { id: 'no-exif-new', capturedAt: null, createdAt: '2026-11-28T10:00:00.000Z' },
    { id: 'new', capturedAt: '2026-11-28T11:00:00.000Z', createdAt: '2026-11-28T08:00:00.000Z' },
    { id: 'unknown', capturedAt: null, createdAt: null },
  ];

  assert.deepEqual(newestFirst(photos).map((photo) => photo.id), [
    'new', 'no-exif-new', 'old', 'unknown',
  ]);
  assert.equal(photos[0].id, 'old'); // does not mutate its input
});

test('isValidEmail checks the basic x@y shape', () => {
  assert.equal(isValidEmail('family@example.com'), true);
  assert.equal(isValidEmail('  a@b  '), true);
  assert.equal(isValidEmail('a@b'), true);
  assert.equal(isValidEmail(''), false);
  assert.equal(isValidEmail('nope'), false);
  assert.equal(isValidEmail('a@'), false);
  assert.equal(isValidEmail('@b'), false);
  assert.equal(isValidEmail('a b@example.com'), false);
  assert.equal(isValidEmail(null), false);
});

test('normalizeDeliveryInput trims, validates and deduplicates', () => {
  assert.deepEqual(normalizeDeliveryInput({
    email: '  Family@Example.com ',
    consent: false,
    photoIds: ['p1', 'p2', 'p1'],
  }), {
    email: 'Family@Example.com',
    consent: false,
    photoIds: ['p1', 'p2'],
  });

  assert.throws(() => normalizeDeliveryInput(null), /must be an object/);
  assert.throws(() => normalizeDeliveryInput({ email: 'bad', consent: true, photoIds: ['p1'] }), /valid email/);
  assert.throws(() => normalizeDeliveryInput({ email: 'a@b', consent: 'yes', photoIds: ['p1'] }), /Consent/);
  assert.throws(() => normalizeDeliveryInput({ email: 'a@b', consent: true, photoIds: [] }), /at least one/);
  assert.throws(() => normalizeDeliveryInput({ email: 'a@b', consent: true, photoIds: 'p1' }), /at least one/);
  assert.throws(() => normalizeDeliveryInput({ email: 'a@b', consent: true, photoIds: [null] }), /Invalid photo/);
});

test('createDelivery queues a delivery, records wording and claims every photo', (t) => {
  const store = createStore(storePath(t));
  store.setConfig({ consent: { wording: 'Our custom wording' } });
  const one = store.addPhoto({ filename: 'a.jpg', path: '/p/a.jpg' });
  const two = store.addPhoto({ filename: 'b.jpg', path: '/p/b.jpg' });

  const delivery = createDelivery(store, {
    email: ' family@example.com ',
    consent: true,
    photoIds: [one.id, two.id],
  });

  assert.equal(delivery.email, 'family@example.com');
  assert.equal(delivery.consent, true);
  assert.equal(delivery.consentText, 'Our custom wording');
  assert.equal(delivery.status, 'queued');
  assert.deepEqual(delivery.photoIds, [one.id, two.id]);
  assert.deepEqual(store.listActivePhotos(), []);

  const stored = store.getDelivery(delivery.id);
  assert.deepEqual(stored, delivery);
  assert.equal(store.getPhoto(one.id).claimedBy, delivery.id);
  assert.equal(store.getPhoto(two.id).claimedBy, delivery.id);

  // The returned copy cannot mutate the store.
  delivery.photoIds.push('bogus');
  assert.deepEqual(store.getDelivery(delivery.id).photoIds, [one.id, two.id]);
});

test('createDelivery rejects invalid input before writing anything', (t) => {
  const store = createStore(storePath(t));
  const photo = store.addPhoto({ filename: 'a.jpg', path: '/p/a.jpg' });
  const valid = { email: 'a@b', consent: true, photoIds: [photo.id] };

  assert.throws(() => createDelivery(store, { ...valid, email: 'nope' }), /valid email/);
  assert.throws(() => createDelivery(store, { ...valid, photoIds: [] }), /at least one/);
  assert.deepEqual(store.listDeliveries(), []);
  assert.equal(store.getPhoto(photo.id).state, 'active');
});

test('admin handlers list all photos, restore, requeue, delete and flush', async (t) => {
  const store = createStore(storePath(t));
  let flushes = 0;
  const handlers = createHandlers({
    store,
    flushOutbox: async () => { flushes += 1; },
  });
  const photo = store.addPhoto({ filename: 'a.jpg', path: '/p/a.jpg' });
  store.setPhotoState(photo.id, 'expired');

  assert.equal(handlers['booth:listAllPhotos']()[0].state, 'expired');
  assert.equal(handlers['booth:restorePhoto'](null, photo.id).state, 'active');

  const delivery = store.addDelivery({ email: 'a@b', consent: true, photoIds: [photo.id] });
  store.updateDelivery(delivery.id, {
    status: 'failed', attemptCount: 2, lastError: 'SMTP down', nextRetryAt: '2026-11-29T00:00:00.000Z',
  });
  const requeued = handlers['booth:resendDelivery'](null, delivery.id, { email: ' fixed@example.com ' });
  assert.equal(requeued.email, 'fixed@example.com');
  assert.equal(requeued.status, 'queued');
  assert.equal(requeued.lastError, null);
  assert.equal(requeued.nextRetryAt, null);

  assert.deepEqual(await handlers['booth:flushOutbox'](), { ok: true });
  assert.equal(flushes, 1);

  handlers['booth:deleteDelivery'](null, delivery.id);
  assert.equal(store.getDelivery(delivery.id), null);
});

test('exportCsv writes a joined CSV and clearEvent exports before wiping', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-export-ipc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createStore(path.join(dir, 'booth.json'));
  const handlers = createHandlers({ store, userDataDir: dir });
  const photo = store.addPhoto({
    filename: 'santa.jpg', path: '/p/santa.jpg', hash: 'abc123',
    capturedAt: '2026-11-28T10:00:00.000Z',
  });
  store.addDelivery({ email: 'family@example.com', consent: true, photoIds: [photo.id] });

  const exported = await handlers['booth:exportCsv']();
  assert.equal(exported.count, 1);
  assert.equal(path.dirname(exported.path), path.join(dir, 'exports'));
  assert.match(path.basename(exported.path), /^consent-export-.+\.csv$/);
  assert.match(fs.readFileSync(exported.path, 'utf8'), /family@example\.com.*santa\.jpg.*abc123/);

  const cleared = handlers['booth:clearEvent']();
  assert.equal(fs.existsSync(cleared.path), true);
  assert.deepEqual(store.listPhotos(), []);
  assert.deepEqual(store.listDeliveries(), []);
});

test('consent keywords are written on delivery and sidecar errors are non-fatal', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-consent-ipc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createStore(path.join(dir, 'booth.json'));
  const photoPath = path.join(dir, 'santa.jpg');
  fs.writeFileSync(photoPath, 'image bytes');
  const photo = store.addPhoto({ filename: 'santa.jpg', path: photoPath });
  const handlers = createHandlers({ store, userDataDir: dir });

  const delivery = handlers['booth:createDelivery'](null, {
    email: 'family@example.com', consent: true, photoIds: [photo.id],
  });
  assert.equal(delivery.status, 'queued');
  assert.match(fs.readFileSync(path.join(dir, 'santa.xmp'), 'utf8'), /Consent=Yes/);

  const written = [];
  store.setConfig({ consent: { writeKeyword: false } });
  applyConsentKeywords(store, delivery, { writer: (file, consent) => written.push([file, consent]) });
  assert.deepEqual(written, []);

  store.setConfig({ consent: { writeKeyword: true } });
  applyConsentKeywords(store, delivery, { writer: (file, consent) => written.push([file, consent]) });
  assert.deepEqual(written, [[photoPath, true]]);

  // A failing sidecar write must never fail delivery handling.
  const logger = { warn() {}, log() {} };
  assert.doesNotThrow(() => applyConsentKeywords(store, delivery, {
    writer: () => { throw new Error('read-only volume'); }, logger,
  }));
});

test('applyConsentKeywords updates the stored hash after embedding metadata', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-consent-hash-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createStore(path.join(dir, 'booth.json'));
  store.setConfig({ consent: { writeKeyword: true } });
  const photo = store.addPhoto({
    filename: 'santa.jpg', path: path.join(dir, 'santa.jpg'), hash: 'old-hash',
  });
  const delivery = store.addDelivery({
    email: 'family@example.com', consent: true, photoIds: [photo.id],
  });

  applyConsentKeywords(store, delivery, {
    writer: () => ({ sidecarPath: path.join(dir, 'santa.xmp'), photoHash: 'new-hash' }),
  });
  assert.equal(store.getPhoto(photo.id).hash, 'new-hash');
});

test('createDelivery rejects photos that are gone or claimed by someone else', (t) => {
  const store = createStore(storePath(t));
  const free = store.addPhoto({ filename: 'free.jpg', path: '/p/free.jpg' });
  const taken = store.addPhoto({ filename: 'taken.jpg', path: '/p/taken.jpg' });
  store.setPhotoState(taken.id, 'claimed', 'another-delivery');

  assert.throws(
    () => createDelivery(store, { email: 'a@b', consent: false, photoIds: [free.id, taken.id] }),
    /Another guest has already claimed/,
  );
  assert.throws(
    () => createDelivery(store, { email: 'a@b', consent: false, photoIds: ['missing'] }),
    /no longer exist/,
  );
  assert.deepEqual(store.listDeliveries(), []);
  assert.equal(store.getPhoto(free.id).state, 'active');
  assert.equal(store.getPhoto(taken.id).claimedBy, 'another-delivery');
});

test('window control handlers delegate to injected main-process callbacks', (t) => {
  const calls = [];
  const handlers = createHandlers({
    store: createStore(storePath(t)),
    openAdmin: () => calls.push('open'),
    closeAdmin: () => calls.push('close'),
    quitApp: () => calls.push('quit'),
  });

  assert.equal(handlers['booth:openAdmin'](), true);
  assert.equal(handlers['booth:closeAdmin'](), true);
  assert.equal(handlers['booth:quitApp'](), true);
  assert.deepEqual(calls, ['open', 'close', 'quit']);
});

test('sendTestEmail handler rejects an invalid recipient', async (t) => {
  const handlers = createHandlers({ store: createStore(storePath(t)) });
  await assert.rejects(
    handlers['booth:sendTestEmail']({}, { to: 'not-an-email' }),
    /valid recipient/,
  );
});

test('sendTestEmail handler queues a test delivery and reports success', async (t) => {
  const store = createStore(storePath(t));
  const handlers = createHandlers({
    store,
    flushOutbox: async () => {
      for (const delivery of store.listDeliveries({ status: 'queued' })) {
        store.updateDelivery(delivery.id, { status: 'sent', sentAt: new Date().toISOString() });
      }
    },
  });
  const result = await handlers['booth:sendTestEmail']({}, { to: ' owner@example.com ' });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'sent');
  const rows = store.listDeliveries();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'test');
  assert.equal(rows[0].email, 'owner@example.com');
  assert.deepEqual(rows[0].photoIds, []);
});

test('sendTestEmail handler surfaces a failed outbox result', async (t) => {
  const store = createStore(storePath(t));
  const handlers = createHandlers({
    store,
    flushOutbox: async () => {
      for (const delivery of store.listDeliveries({ status: 'queued' })) {
        store.updateDelivery(delivery.id, { status: 'failed', lastError: 'SMTP down' });
      }
    },
  });
  const result = await handlers['booth:sendTestEmail']({}, { to: 'owner@example.com' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'failed');
  assert.equal(result.error, 'SMTP down');
});

test('chooseFolder returns the selected directory and seeds the current path', async () => {
  const calls = [];
  const folder = await chooseFolder(
    { defaultPath: ' /photos ' },
    {
      showOpenDialog: async (options) => {
        calls.push(options);
        return { canceled: false, filePaths: ['/photos/santa'] };
      },
    },
  );

  assert.equal(folder, '/photos/santa');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].defaultPath, '/photos');
  assert.ok(calls[0].properties.includes('openDirectory'));
});

test('chooseFolder parents the dialog to the admin window', async () => {
  const adminWindow = { isDestroyed: () => false };
  const calls = [];
  await chooseFolder(
    { parentWindow: adminWindow },
    {
      showOpenDialog: async (...args) => {
        calls.push(args);
        return { canceled: false, filePaths: ['/photos'] };
      },
    },
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], adminWindow);
  assert.equal(calls[0][1].title, 'Choose the photo folder');
});

test('chooseFolder resolves to null when the dialog is cancelled', async () => {
  const folder = await chooseFolder({}, {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
  });
  assert.equal(folder, null);
});

test('chooseFolder rejects when no native dialog is available', async () => {
  await assert.rejects(chooseFolder({}, null), /Folder picker is unavailable/);
});

test('booth:pickFolder delegates to the injected folder picker', async (t) => {
  const args = [];
  const handlers = createHandlers({
    store: createStore(storePath(t)),
    pickFolder: async (options) => {
      args.push(options);
      return '/photos/santa';
    },
    getFolderDialogParent: () => ({ id: 'admin' }),
  });

  assert.equal(await handlers['booth:pickFolder']({}, '/photos'), '/photos/santa');
  assert.deepEqual(args, [{ defaultPath: '/photos', parentWindow: { id: 'admin' } }]);
});

test('Microsoft OAuth handlers delegate to the injected manager', (t) => {
  const handlers = createHandlers({
    store: createStore(storePath(t)),
    microsoft: {
      status: () => ({ ready: false }),
      signIn: async (payload) => ({ signedInAs: 'someone@hotmail.com', ...payload }),
      signOut: () => ({ ready: false }),
    },
  });

  assert.deepEqual(handlers['booth:microsoftStatus'](), { ready: false });
  assert.equal(handlers['booth:microsoftSignOut']().ready, false);
  return handlers['booth:microsoftSignIn'](null, { clientId: 'client-123' }).then((result) => {
    assert.equal(result.signedInAs, 'someone@hotmail.com');
    assert.equal(result.clientId, 'client-123');
  });
});
