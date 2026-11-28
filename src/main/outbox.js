'use strict';

// Serial delivery worker over store deliveries. Pure Node, no Electron.
// `sendDelivery` is injected by main so this module stays testable.

const BASE_BACKOFF_MS = 30 * 60 * 1000; // 30 minutes
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000; // 6 hours
const DEFAULT_INTERVAL_MS = 10 * 1000;

function backoffMs(attemptCount) {
  const attempt = Math.max(1, Math.floor(Number(attemptCount)) || 1);
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** (attempt - 1));
}

function errorMessage(err) {
  const message = (err && err.message) || String(err);
  return message.slice(0, 500);
}

function isDue(delivery, currentTime) {
  if (delivery.status === 'queued') return true;
  if (delivery.status !== 'failed') return false;
  const retryAt = Date.parse(delivery.nextRetryAt);
  // Legacy failed rows with a missing/invalid timestamp are retryable rather
  // than being stuck forever.
  return !Number.isFinite(retryAt) || retryAt <= currentTime;
}

function createdTime(delivery) {
  const time = Date.parse(delivery.createdAt);
  return Number.isFinite(time) ? time : 0;
}

function createOutbox({
  store,
  sendDelivery,
  logger = console,
  intervalMs = DEFAULT_INTERVAL_MS,
  now = () => Date.now(),
} = {}) {
  if (!store || typeof store.listDeliveries !== 'function' || typeof store.updateDelivery !== 'function') {
    throw new TypeError('createOutbox requires a store');
  }
  if (typeof sendDelivery !== 'function') {
    throw new TypeError('createOutbox requires sendDelivery');
  }
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new TypeError('intervalMs must be a positive number');
  }

  function log(level, message) {
    const fn = logger && (logger[level] || logger.log);
    if (typeof fn === 'function') fn.call(logger, message);
  }

  let timer = null;
  let inFlight = null;

  async function drain() {
    const skipped = new Set();
    for (;;) {
      const currentTime = now();
      const next = store.listDeliveries()
        .filter((delivery) => !skipped.has(delivery.id) && isDue(delivery, currentTime))
        .sort((a, b) => createdTime(a) - createdTime(b))[0];
      if (!next) return;

      let claimed;
      try {
        claimed = store.updateDelivery(next.id, { status: 'sending', nextRetryAt: null });
      } catch (err) {
        skipped.add(next.id);
        log('warn', `[outbox] Could not claim delivery ${next.id}: ${errorMessage(err)}`);
        continue;
      }

      try {
        await sendDelivery(claimed);
        store.updateDelivery(claimed.id, {
          status: 'sent',
          sentAt: new Date(now()).toISOString(),
          lastError: null,
          nextRetryAt: null,
        });
        log('log', `[outbox] Delivery ${claimed.id} sent`);
      } catch (err) {
        const attemptCount = (Number(claimed.attemptCount) || 0) + 1;
        try {
          store.updateDelivery(claimed.id, {
            status: 'failed',
            attemptCount,
            lastError: errorMessage(err),
            nextRetryAt: new Date(now() + backoffMs(attemptCount)).toISOString(),
          });
        } catch (updateErr) {
          log('warn', `[outbox] Could not record failure for ${claimed.id}: ${errorMessage(updateErr)}`);
        }
        log('warn', `[outbox] Delivery ${claimed.id} failed (attempt ${attemptCount}): ${errorMessage(err)}`);
      }
    }
  }

  // A second flush shares the in-flight drain, so no two sends can overlap
  // (and a queued delivery can never be claimed twice in one process).
  function flush() {
    if (!inFlight) {
      inFlight = drain().finally(() => { inFlight = null; });
    }
    return inFlight;
  }

  function resetStaleSending() {
    for (const delivery of store.listDeliveries({ status: 'sending' })) {
      // A crash after claiming but before send/result leaves the row in
      // 'sending'. Requeue it. This carries a small double-send risk in that
      // crash window, which is acceptable for this app.
      store.updateDelivery(delivery.id, { status: 'queued', nextRetryAt: null });
    }
  }

  return {
    start() {
      if (timer) return flush();
      resetStaleSending();
      timer = setInterval(() => {
        flush().catch((err) => log('warn', `[outbox] Flush failed: ${errorMessage(err)}`));
      }, intervalMs);
      return flush();
    },

    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },

    flush,
  };
}

module.exports = {
  createOutbox,
  backoffMs,
  BASE_BACKOFF_MS,
  MAX_BACKOFF_MS,
  DEFAULT_INTERVAL_MS,
};
