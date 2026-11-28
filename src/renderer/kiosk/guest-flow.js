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

  return { isValidEmail, buildDeliveryPayload };
});
