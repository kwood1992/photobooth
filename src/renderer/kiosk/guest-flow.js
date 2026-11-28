'use strict';

// Pure helpers for the kiosk guest flow. Loaded as a plain script in the
// renderer (window.GuestFlow) and required directly by node:test.
(function expose(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.GuestFlow = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createApi() {
  const BASIC_EMAIL = /^[^\s@]+@[^\s@]+$/;

  function isValidEmail(value) {
    return typeof value === 'string' && BASIC_EMAIL.test(value.trim());
  }

  // Back should step through the guest flow in reverse, not jump to the start.
  const BACK_TARGETS = { deliver: 'browse', confirm: 'deliver' };
  function backTarget(screen) {
    return BACK_TARGETS[screen] || 'browse';
  }

  // Build the IPC payload from what the guest actually saw on screen.
  function buildDeliveryPayload({ email, consent, photoIds } = {}) {
    const trimmed = typeof email === 'string' ? email.trim() : '';
    if (!isValidEmail(trimmed)) throw new TypeError('Please enter a valid email address');
    if (!Array.isArray(photoIds) || photoIds.length === 0) {
      throw new TypeError('Select at least one photo to send');
    }
    return {
      email: trimmed,
      consent: consent === true,
      photoIds: [...new Set(photoIds)],
    };
  }

  // Guest-facing confirmation copy. Names the destination and sending address
  // so guests know what to look for, and sets expectations about delays/junk.
  function deliveryStatusMessage({ email, config } = {}) {
    const to = typeof email === 'string' ? email.trim() : '';
    const smtp = config && config.email && config.email.smtp ? config.email.smtp : {};
    const fromAddress = typeof smtp.fromAddress === 'string' ? smtp.fromAddress.trim() : '';
    const fromName = typeof smtp.fromName === 'string' ? smtp.fromName.trim() : '';
    const from = fromAddress
      ? (fromName ? `${fromName} <${fromAddress}>` : fromAddress)
      : (fromName || 'the photo booth');
    const destination = to ? ` to ${to} from ${from}` : ` from ${from}`;
    return `We'll send your photos${destination}. Delivery can take a few minutes — if it hasn't arrived, please check your junk/spam folder.`;
  }

  return { isValidEmail, backTarget, buildDeliveryPayload, deliveryStatusMessage };
});
