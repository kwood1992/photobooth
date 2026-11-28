'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../src/main/store');
const {
  createOutbox,
  backoffMs,
  isRateLimitError,
  rateLimitDelayMs,
  RETRY_DELAYS_MS,
  MAX_BACKOFF_MS,
} = require('../src/main/outbox');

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

test('backoff is 5, 10, 15, 30 then 60 minutes', () => {
  assert.deepEqual(RETRY_DELAYS_MS, [5, 10, 15, 30, 60].map((m) => m * 60 * 1000));
  assert.equal(MAX_BACKOFF_MS, 60 * 60 * 1000);
  assert.equal(backoffMs(1), 5 * 60 * 1000);
  assert.equal(backoffMs(2), 10 * 60 * 1000);
  assert.equal(backoffMs(3), 15 * 60 * 1000);
  assert.equal(backoffMs(4), 30 * 60 * 1000);
  assert.equal(backoffMs(5), 60 * 60 * 1000);
  assert.equal(backoffMs(10), 60 * 60 * 1000);
});

test('rate limit errors are detected and retry durations parsed', () => {
  assert.equal(isRateLimitError(new Error('421 4.7.0 Too many messages')), true);
  assert.equal(isRateLimitError(new Error('450 4.7.1 Sending limit exceeded')), true);
  assert.equal(isRateLimitError(new Error('550 5.7.1 Authentication unsuccessful')), false);
  assert.equal(
    rateLimitDelayMs(new Error('421 4.7.0 rate limit; try again in 5 minutes')),
    5 * 60 * 1000 + 10 * 1000,
  );
  assert.equal(rateLimitDelayMs(new Error('Retry-After: 120')), 120 * 1000 + 10 * 1000);
  assert.equal(rateLimitDelayMs(new Error('rate limit exceeded'), 20 * 60 * 1000), 20 * 60 * 1000);
});

test('retry schedule can be overridden and read on each failure', async (t) => {
  const { store } = setup(t);
  let delays = [1 * 60 * 1000, 2 * 60 * 1000];
  const outbox = createOutbox({
    store,
    sendDelivery: async () => { throw new Error('offline'); },
    logger: { log() {}, warn() {} },
    intervalMs: 60 * 60 * 1000,
    retryDelaysMs: () => delays,
  });
  t.after(() => outbox.stop());
  const delivery = queue(store);

  await outbox.flush();
  assert.ok(Math.abs(retryDelay(store.getDelivery(delivery.id)) - 60 * 1000) < 2000);

  delays = [7 * 60 * 1000];
  store.updateDelivery(delivery.id, { nextRetryAt: new Date(Date.now() - 1000).toISOString() });
  await outbox.flush();
  assert.ok(Math.abs(retryDelay(store.getDelivery(delivery.id)) - 7 * 60 * 1000) < 2000);
});

test('a rate limit pauses all sending until the limit clears', async (t) => {
  const { store, outbox, setSender } = setup(t);
  const first = queue(store);
  const second = queue(store);
  let attempts = 0;
  setSender(async () => {
    attempts += 1;
    throw new Error('421 4.7.0 rate limit exceeded, try again in 2 minutes');
  });

  await outbox.flush();
  assert.equal(attempts, 1);
  const failed = store.getDelivery(first.id);
  assert.ok(retryDelay(failed) >= 2 * 60 * 1000);
  assert.ok(retryDelay(failed) <= 2 * 60 * 1000 + 11 * 1000);
  assert.ok(outbox.cooldownUntil() > Date.now());
  assert.equal(store.getDelivery(second.id).status, 'queued');

  await outbox.flush();
  assert.equal(attempts, 1);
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
  assert.ok(retryDelay(failed) >= 4 * 60 * 1000);
  assert.ok(retryDelay(failed) <= 6 * 60 * 1000);

  await outbox.flush();
  assert.equal(attempts, 1);
  assert.equal(store.getDelivery(delivery.id).attemptCount, 1);
});

test('backoff grows with each failed attempt', async (t) => {
  const { store, outbox, setSender } = setup(t);
  const delivery = queue(store);
  setSender(async () => { throw new Error('offline'); });

  for (const [attempt, minutes] of [[1, 5], [2, 10], [3, 15], [4, 30], [5, 60]]) {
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
