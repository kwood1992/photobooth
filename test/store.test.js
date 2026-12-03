'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore, Store } = require('../src/main/store');

function storePath(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'booth.json');
}

test('a new store is empty and has no file yet', (t) => {
  const filePath = storePath(t);
  const store = createStore(filePath);

  assert.ok(store instanceof Store);
  assert.deepEqual(store.getConfig(), {});
  assert.deepEqual(store.listPhotos(), []);
  assert.deepEqual(store.listActivePhotos(), []);
  assert.deepEqual(store.listDeliveries(), []);
  assert.equal(fs.existsSync(filePath), false);
});

test('addPhoto assigns id, active state and createdAt', (t) => {
  const store = createStore(storePath(t));
  const photo = store.addPhoto({
    filename: 'santa-01.jpg',
    path: '/photos/santa-01.jpg',
    hash: 'abc123',
    width: 1920,
    height: 1080,
    capturedAt: '2026-11-28T10:00:00.000Z',
  });

  assert.match(photo.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.equal(photo.state, 'active');
  assert.equal(photo.claimedBy, null);
  assert.equal(photo.width, 1920);
  assert.equal(photo.capturedAt, '2026-11-28T10:00:00.000Z');
  assert.ok(!Number.isNaN(Date.parse(photo.createdAt)));
  assert.equal(store.listActivePhotos().length, 1);
  assert.throws(() => store.addPhoto({}), /filename is required/);
});

test('updatePhotoHash persists a new hash and validates it', (t) => {
  const filePath = storePath(t);
  const store = createStore(filePath);
  const photo = store.addPhoto({ filename: 'santa-01.jpg', path: '/photos/santa-01.jpg', hash: 'old' });

  const updated = store.updatePhotoHash(photo.id, 'new');
  assert.equal(updated.hash, 'new');
  assert.equal(createStore(filePath).getPhoto(photo.id).hash, 'new');
  assert.throws(() => store.updatePhotoHash(photo.id, ''), /photo\.hash/);
  assert.throws(() => store.updatePhotoHash('missing', 'new'), /Photo not found/);
});

test('photos and deliveries round-trip through disk atomically', (t) => {
  const filePath = storePath(t);
  const store = createStore(filePath);
  const photo = store.addPhoto({ filename: 'santa-02.jpg', path: '/photos/santa-02.jpg' });
  const delivery = store.addDelivery({
    email: 'family@example.com',
    consent: true,
    consentText: 'I agree to receive these photos',
    photoIds: [photo.id],
  });

  assert.equal(delivery.status, 'queued');
  assert.equal(delivery.kind, 'delivery');
  assert.equal(delivery.attemptCount, 0);
  assert.equal(delivery.sentAt, null);
  assert.equal(fs.existsSync(filePath), true);
  assert.equal(fs.existsSync(`${filePath}.tmp`), false);

  store.save();
  const reloaded = createStore(filePath);
  assert.deepEqual(reloaded.getPhoto(photo.id), store.getPhoto(photo.id));
  assert.deepEqual(reloaded.getDelivery(delivery.id), store.getDelivery(delivery.id));
  assert.equal(reloaded.listActivePhotos().length, 1);

  const attempted = reloaded.updateDelivery(delivery.id, {
    status: 'sending',
    attemptCount: 1,
    nextRetryAt: '2026-11-28T11:00:00.000Z',
  });
  assert.equal(attempted.status, 'sending');
  assert.equal(attempted.attemptCount, 1);
  assert.equal(createStore(filePath).getDelivery(delivery.id).status, 'sending');
});

test('active photos transition to claimed or expired with guards', (t) => {
  const store = createStore(storePath(t));
  const claimed = store.addPhoto({ filename: 'a.jpg', path: '/p/a.jpg' });
  const expired = store.addPhoto({ filename: 'b.jpg', path: '/p/b.jpg' });
  const unclaimed = store.addPhoto({ filename: 'c.jpg', path: '/p/c.jpg' });

  const claimedPhoto = store.setPhotoState(claimed.id, 'claimed', 'delivery-1');
  assert.equal(claimedPhoto.state, 'claimed');
  assert.equal(claimedPhoto.claimedBy, 'delivery-1');
  assert.equal(store.listActivePhotos().length, 2);
  assert.deepEqual(store.listPhotos({ state: 'claimed' }), [claimedPhoto]);

  const expiredPhoto = store.setPhotoState(expired.id, 'expired');
  assert.equal(expiredPhoto.state, 'expired');
  assert.equal(expiredPhoto.claimedBy, null);
  assert.deepEqual(store.listPhotos((p) => p.state === 'expired'), [expiredPhoto]);

  assert.throws(() => store.setPhotoState(expired.id, 'claimed', 'delivery-2'), /Cannot transition/);
  assert.throws(() => store.setPhotoState(claimed.id, 'bogus'), /Invalid photo state/);
  assert.throws(() => store.setPhotoState(unclaimed.id, 'claimed'), /claimedBy is required/);
  assert.throws(() => store.setPhotoState('missing', 'expired'), /Photo not found/);
  assert.equal(store.setPhotoState(claimed.id, 'claimed').state, 'claimed'); // idempotent
});

test('restorePhoto moves an expired photo back to active', (t) => {
  const filePath = storePath(t);
  const store = createStore(filePath);
  const photo = store.addPhoto({ filename: 'c.jpg', path: '/p/c.jpg' });

  store.setPhotoState(photo.id, 'expired');
  assert.equal(store.getPhoto(photo.id).state, 'expired');

  const restored = store.restorePhoto(photo.id);
  assert.equal(restored.state, 'active');
  assert.equal(restored.claimedBy, null);
  assert.equal(createStore(filePath).getPhoto(photo.id).state, 'active');
});

test('a claimed photo can expire on timeout', (t) => {
  const store = createStore(storePath(t));
  const photo = store.addPhoto({ filename: 'd.jpg', path: '/p/d.jpg' });

  store.setPhotoState(photo.id, 'claimed', 'delivery-9');
  const timedOut = store.setPhotoState(photo.id, 'expired');
  assert.equal(timedOut.state, 'expired');
  assert.equal(timedOut.claimedBy, null);
});

test('test deliveries can be queued without photos', (t) => {
  const store = createStore(storePath(t));
  const delivery = store.addDelivery({
    email: 'owner@example.com',
    consent: false,
    photoIds: [],
    kind: 'test',
  });
  assert.equal(delivery.kind, 'test');
  assert.deepEqual(delivery.photoIds, []);
  assert.equal(store.getDelivery(delivery.id).status, 'queued');
  assert.throws(
    () => store.addDelivery({ email: 'a@b', consent: false, kind: 'bogus' }),
    /delivery.kind/,
  );
});

test('deleteDelivery and deletePhoto remove only the requested record', (t) => {
  const filePath = storePath(t);
  const store = createStore(filePath);
  const one = store.addPhoto({ filename: 'a.jpg', path: '/p/a.jpg' });
  const two = store.addPhoto({ filename: 'b.jpg', path: '/p/b.jpg' });
  const first = store.addDelivery({ email: 'a@b', consent: true, photoIds: [one.id] });
  const second = store.addDelivery({ email: 'c@d', consent: false, photoIds: [two.id] });

  assert.deepEqual(store.deleteDelivery(first.id), first);
  assert.deepEqual(store.listDeliveries().map((item) => item.id), [second.id]);
  assert.throws(() => store.deleteDelivery(first.id), /Delivery not found/);

  assert.deepEqual(store.deletePhoto(one.id), one);
  assert.deepEqual(store.listPhotos().map((item) => item.id), [two.id]);
  assert.throws(() => store.deletePhoto(one.id), /Photo not found/);

  const reloaded = createStore(filePath);
  assert.equal(reloaded.listDeliveries().length, 1);
  assert.equal(reloaded.listPhotos().length, 1);
});

test('clearEvent wipes photos and deliveries but keeps config', (t) => {
  const filePath = storePath(t);
  const store = createStore(filePath);
  store.setConfig({ watchedFolder: '/keep/me' });
  store.addPhoto({ filename: 'a.jpg', path: '/p/a.jpg' });
  store.addDelivery({ email: 'a@b', consent: true, photoIds: [] });

  assert.deepEqual(store.clearEvent(), { photos: 1, deliveries: 1 });
  assert.deepEqual(store.listPhotos(), []);
  assert.deepEqual(store.listDeliveries(), []);

  const reloaded = createStore(filePath);
  assert.equal(reloaded.getConfig().watchedFolder, '/keep/me');
  assert.deepEqual(reloaded.listPhotos(), []);
  assert.deepEqual(reloaded.listDeliveries(), []);
});

test('a corrupt file is backed up and the store starts fresh', (t) => {
  const filePath = storePath(t);
  fs.writeFileSync(filePath, '{ this is not json', 'utf8');

  const store = createStore(filePath);
  assert.deepEqual(store.listPhotos(), []);
  assert.deepEqual(store.listDeliveries(), []);
  assert.equal(fs.existsSync(filePath), false);

  const backups = fs.readdirSync(path.dirname(filePath)).filter((name) => name.includes('.corrupt-'));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(path.dirname(filePath), backups[0]), 'utf8'), '{ this is not json');

  const fresh = store.addPhoto({ filename: 'e.jpg', path: '/p/e.jpg' });
  assert.equal(createStore(filePath).getPhoto(fresh.id).state, 'active');
});
