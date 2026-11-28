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
