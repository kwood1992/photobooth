'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isValidEmail, buildDeliveryPayload } = require('../src/renderer/kiosk/guest-flow');

test('guest-flow email validation matches the basic address shape', () => {
  assert.equal(isValidEmail('parent@example.com'), true);
  assert.equal(isValidEmail(' parent@example.com '), true);
  assert.equal(isValidEmail('parent@example'), true);
  assert.equal(isValidEmail('parent'), false);
  assert.equal(isValidEmail(''), false);
  assert.equal(isValidEmail(undefined), false);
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

test('buildDeliveryPayload rejects incomplete input', () => {
  assert.throws(() => buildDeliveryPayload(), /valid email/);
  assert.throws(() => buildDeliveryPayload({ email: 'nope', photoIds: ['p1'] }), /valid email/);
  assert.throws(() => buildDeliveryPayload({ email: 'a@b', photoIds: [] }), /at least one/);
  assert.throws(() => buildDeliveryPayload({ email: 'a@b' }), /at least one/);
});
