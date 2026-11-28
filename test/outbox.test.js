'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../src/main/store');
const { createOutbox, backoffMs, BASE_BACKOFF_MS, MAX_BACKOFF_MS } = require('../src/main/outbox');

function setup(t, sender = async () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'booth.json');
  const store = createStore(filePath);
  let sendDelivery = sender;
  const outbox = createOutbox({
    store,
    sendDelivery: (delivery) => sendDelivery(delivery),
    logger: { log() {}, warn() {} },
    intervalMs: 60 * 60 * 1000, // tests drive flush() directly
  });
  t.after(() => outbox.stop());
  return { store, outbox, filePath, setSender: (fn) => { sendDelivery = fn; } };
}

function queue(store) {
  return store.addDelivery({
    email: 'family@example.com',
    consent: true,
    photoIds: ['photo-1'],
  });
}

function retryDelay(delivery) {
  const delay = Date.parse(delivery.nextRetryAt) - Date.now();
  return delay;
}

test('backoff starts at 30 minutes, doubles, and caps at 6 hours', () => {
  assert.equal(BASE_BACKOFF_MS, 30 * 60 * 1000);
  assert.equal(MAX_BACKOFF_MS, 6 * 60 * 60 * 1000);
  assert.equal(backoffMs(1), 30 * 60 * 1000);
  assert.equal(backoffMs(2), 60 * 60 * 1000);
  assert.equal(backoffMs(3), 120 * 60 * 1000);
  assert.equal(backoffMs(10), 6 * 60 * 60 * 1000);
});

test('a queued delivery is sent once and never resent', async (t) => {
  const { store, outbox, setSender } = setup(t);
  const delivery = queue(store);
  const sent = [];
  setSender(async (item) => { sent.push(item.id); });

  await outbox.flush();
  const done = store.getDelivery(delivery.id);
  assert.equal(done.status, 'sent');
  assert.ok(done.sentAt && Number.isFinite(Date.parse(done.sentAt)));
  assert.equal(done.lastError, null);
  assert.equal(done.attemptCount, 0);
  assert.deepEqual(sent, [delivery.id]);

  await outbox.flush();
  assert.deepEqual(sent, [delivery.id]);
});

test('a failed delivery is retried only after a future nextRetryAt', async (t) => {
  const { store, outbox, setSender } = setup(t);
  const delivery = queue(store);
  let attempts = 0;
  setSender(async () => {
    attempts += 1;
    throw new Error('SMTP down');
  });

  await outbox.flush();
  const failed = store.getDelivery(delivery.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.attemptCount, 1);
  assert.match(failed.lastError, /SMTP down/);
  assert.ok(retryDelay(failed) >= 29 * 60 * 1000);
  assert.ok(retryDelay(failed) <= 31 * 60 * 1000);

  await outbox.flush();
  assert.equal(attempts, 1);
  assert.equal(store.getDelivery(delivery.id).attemptCount, 1);
});

test('backoff grows with each failed attempt', async (t) => {
  const { store, outbox, setSender } = setup(t);
  const delivery = queue(store);
  setSender(async () => { throw new Error('offline'); });

  for (const [attempt, minutes] of [[1, 30], [2, 60], [3, 120]]) {
    await outbox.flush();
    const failed = store.getDelivery(delivery.id);
    assert.equal(failed.attemptCount, attempt);
    const delay = retryDelay(failed);
    assert.ok(delay >= (minutes - 1) * 60 * 1000 && delay <= (minutes + 1) * 60 * 1000);
    // Pretend the backoff has elapsed so the next flush retries immediately.
    store.updateDelivery(delivery.id, { nextRetryAt: new Date(Date.now() - 1000).toISOString() });
  }
  assert.equal(store.getDelivery(delivery.id).status, 'failed');
});

test('start requeues stale sending deliveries from a crashed run', async (t) => {
  const { store, outbox, setSender } = setup(t);
  const delivery = queue(store);
  store.updateDelivery(delivery.id, { status: 'sending', attemptCount: 1 });
  const sent = [];
  setSender(async (item) => { sent.push(item.id); });

  await outbox.start();
  assert.deepEqual(sent, [delivery.id]);
  assert.equal(store.getDelivery(delivery.id).status, 'sent');
});

test('a queued delivery survives a store reload', async (t) => {
  const { store, outbox: _first, filePath, setSender } = setup(t);
  const delivery = queue(store);
  setSender(async () => {});

  const reloaded = createStore(filePath);
  const resumed = createOutbox({
    store: reloaded,
    sendDelivery: async (item) => { assert.equal(item.id, delivery.id); },
    logger: { log() {}, warn() {} },
    intervalMs: 60 * 60 * 1000,
  });
  t.after(() => resumed.stop());
  await resumed.flush();
  assert.equal(reloaded.getDelivery(delivery.id).status, 'sent');
});

test('only one delivery is in flight at a time', async (t) => {
  const { store, outbox, setSender } = setup(t);
  queue(store);
  queue(store);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const started = [];
  setSender(async () => {
    started.push(Date.now());
    await gate;
  });

  const flushing = outbox.flush();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(started.length, 1);
  release();
  await flushing;
  assert.equal(started.length, 2);
  assert.deepEqual(store.listDeliveries().map((item) => item.status), ['sent', 'sent']);
});
