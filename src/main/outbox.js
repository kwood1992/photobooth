'use strict';

// Serial delivery worker over store deliveries. Pure Node, no Electron.
// `sendDelivery` is injected by main so this module stays testable.

// Default delays after failed attempts 1, 2, 3, 4 and 5+ respectively. The
// admin panel can override the schedule; the last value applies thereafter.
const RETRY_DELAYS_MS = [5, 10, 15, 30, 60].map((minutes) => minutes * 60 * 1000);
const MAX_BACKOFF_MS = RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1]; // 1 hour
const DEFAULT_RATE_LIMIT_FALLBACK_MS = 15 * 60 * 1000;
const MIN_RATE_LIMIT_MS = 60 * 1000;
const MAX_RATE_LIMIT_MS = 6 * 60 * 60 * 1000;
const DEFAULT_INTERVAL_MS = 10 * 1000;

function backoffMs(attemptCount, delays = RETRY_DELAYS_MS) {
  const schedule = Array.isArray(delays) && delays.length > 0 ? delays : RETRY_DELAYS_MS;
  const attempt = Math.max(1, Math.floor(Number(attemptCount)) || 1);
  return schedule[Math.min(attempt, schedule.length) - 1];
}

// SMTP 4xx throttling responses mean "slow down", not "give up". When the
// server includes a duration we wait for it; otherwise we use the configured
// fallback and pause all sending, not just the failed message.
const RATE_LIMIT_RE = /\b(?:421|450|452|4\.\d\.\d)\b|too many (?:messages|recipients|connections|emails|sends)|rate[- ]?limit|throttl|quota|sending limit|try again (?:in|after)|temporarily (?:unavailable|rejected)/i;

function isRateLimitError(err) {
  return RATE_LIMIT_RE.test((err && err.message) || String(err || ''));
}

const MINUTE_UNITS = /^(?:m|min|mins|minute|minutes)$/i;
const HOUR_UNITS = /^(?:h|hr|hrs|hour|hours)$/i;
const SECOND_UNITS = /^(?:s|sec|secs|second|seconds)$/i;

function durationFromMatch(match, { bareUnit = 'minutes' } = {}) {
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2] || bareUnit;
  if (!Number.isFinite(amount) || amount <= 0) return null;
  let ms;
  if (MINUTE_UNITS.test(unit)) ms = amount * 60 * 1000;
  else if (HOUR_UNITS.test(unit)) ms = amount * 60 * 60 * 1000;
  else if (SECOND_UNITS.test(unit)) ms = amount * 1000;
  else return null;
  return Math.min(MAX_RATE_LIMIT_MS, Math.max(MIN_RATE_LIMIT_MS, ms)) + 10 * 1000;
}

function rateLimitDelayMs(err, fallbackMs = DEFAULT_RATE_LIMIT_FALLBACK_MS) {
  const text = (err && err.message) || String(err || '');
  const unit = '(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours)?';
  const candidates = [
    [new RegExp(`retry[- ]?after\\s*:?\\s*(\\d+)\\s*${unit}`, 'i'), { bareUnit: 'seconds' }],
    [new RegExp(`(?:try again (?:in|after)|wait|in)\\s*(\\d+)\\s*${unit}`, 'i'), {}],
    [new RegExp(`(\\d+)\\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours)\\b`, 'i'), {}],
  ];
  for (const [pattern, options] of candidates) {
    const delay = durationFromMatch(pattern.exec(text), options);
    if (delay != null) return delay;
  }
  const fallback = Number(fallbackMs);
  const safe = Number.isFinite(fallback) && fallback > 0 ? fallback : DEFAULT_RATE_LIMIT_FALLBACK_MS;
  return Math.min(MAX_RATE_LIMIT_MS, Math.max(MIN_RATE_LIMIT_MS, safe));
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
  retryDelaysMs = RETRY_DELAYS_MS,
  rateLimitFallbackMs = DEFAULT_RATE_LIMIT_FALLBACK_MS,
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
  let rateLimitedUntil = 0;

  // Settings can change while the app is running, so read them at failure
  // time rather than freezing the schedule when the outbox is created.
  function currentDelays() {
    return typeof retryDelaysMs === 'function' ? retryDelaysMs() : retryDelaysMs;
  }

  function currentRateLimitFallback() {
    return typeof rateLimitFallbackMs === 'function' ? rateLimitFallbackMs() : rateLimitFallbackMs;
  }

  async function drain() {
    const skipped = new Set();
    for (;;) {
      const currentTime = now();
      if (currentTime < rateLimitedUntil) return;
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
        const rateLimited = isRateLimitError(err);
        const delay = rateLimited
          ? rateLimitDelayMs(err, currentRateLimitFallback())
          : backoffMs(attemptCount, currentDelays());
        const failureTime = now();
        const retryAt = failureTime + delay;
        if (rateLimited) rateLimitedUntil = Math.max(rateLimitedUntil, retryAt);
        try {
          store.updateDelivery(claimed.id, {
            status: 'failed',
            attemptCount,
            lastError: errorMessage(err),
            nextRetryAt: new Date(retryAt).toISOString(),
          });
        } catch (updateErr) {
          log('warn', `[outbox] Could not record failure for ${claimed.id}: ${errorMessage(updateErr)}`);
        }
        const pauseNote = rateLimited
          ? ` — rate limit; pausing all sends for ${Math.round(delay / 1000)}s`
          : '';
        log('warn', `[outbox] Delivery ${claimed.id} failed (attempt ${attemptCount}): ${errorMessage(err)}${pauseNote}`);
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
    cooldownUntil: () => rateLimitedUntil,
  };
}

module.exports = {
  createOutbox,
  backoffMs,
  isRateLimitError,
  rateLimitDelayMs,
  RETRY_DELAYS_MS,
  MAX_BACKOFF_MS,
  DEFAULT_RATE_LIMIT_FALLBACK_MS,
  DEFAULT_INTERVAL_MS,
};
