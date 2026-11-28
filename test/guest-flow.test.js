'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isValidEmail,
  backTarget,
  buildDeliveryPayload,
  deliveryStatusMessage,
} = require('../src/renderer/kiosk/guest-flow');

test('guest-flow email validation matches the basic address shape', () => {
  assert.equal(isValidEmail('parent@example.com'), true);
  assert.equal(isValidEmail(' parent@example.com '), true);
  assert.equal(isValidEmail('parent@example'), true);
  assert.equal(isValidEmail('parent'), false);
  assert.equal(isValidEmail(''), false);
  assert.equal(isValidEmail(undefined), false);
});

test('back from confirm returns to email entry, not photo selection', () => {
  assert.equal(backTarget('confirm'), 'deliver');
  assert.equal(backTarget('deliver'), 'browse');
  assert.equal(backTarget('browse'), 'browse');
  assert.equal(backTarget('unknown'), 'browse');
});

test('buildDeliveryPayload trims, defaults consent and copies photo ids', () => {
  assert.deepEqual(buildDeliveryPayload({
    email: '  parent@example.com  ',
    consent: true,
    photoIds: ['p1', 'p2', 'p1'],
  }), {
    email: 'parent@example.com',
    consent: true,
    photoIds: ['p1', 'p2'],
  });

  // consent is off/hidden: the guest never opted in.
  assert.deepEqual(buildDeliveryPayload({
    email: 'parent@example.com',
    photoIds: ['p1'],
  }), {
    email: 'parent@example.com',
    consent: false,
    photoIds: ['p1'],
  });
});

test('done screen names the sender, recipient, delay and junk folder', () => {
  const message = deliveryStatusMessage({
    email: 'parent@example.com',
    config: { email: { smtp: { fromName: 'Santa Photos', fromAddress: 'santa@gmail.com' } } },
  });
  assert.match(message, /parent@example\.com/);
  assert.match(message, /Santa Photos <santa@gmail\.com>/);
  assert.match(message, /few minutes/);
  assert.match(message, /junk\/spam folder/);
  assert.doesNotMatch(message, /queued/i);
  assert.doesNotMatch(message, /internet is available/i);
});

test('buildDeliveryPayload rejects incomplete input', () => {
  assert.throws(() => buildDeliveryPayload(), /valid email/);
  assert.throws(() => buildDeliveryPayload({ email: 'nope', photoIds: ['p1'] }), /valid email/);
  assert.throws(() => buildDeliveryPayload({ email: 'a@b', photoIds: [] }), /at least one/);
  assert.throws(() => buildDeliveryPayload({ email: 'a@b' }), /at least one/);
});
