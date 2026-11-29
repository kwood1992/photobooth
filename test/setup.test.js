'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { completeSetup } = require('../src/main/setup');

test('setup closes the admin window before starting kiosk mode', () => {
  const order = [];
  const result = completeSetup({
    configured: true,
    closeAdmin: () => order.push('closeAdmin'),
    startKiosk: () => order.push('startKiosk'),
  });

  assert.equal(result, true);
  assert.deepEqual(order, ['closeAdmin', 'startKiosk']);
});

test('setup without a PIN does not start the kiosk', () => {
  const order = [];
  const result = completeSetup({
    configured: false,
    closeAdmin: () => order.push('closeAdmin'),
    startKiosk: () => order.push('startKiosk'),
  });

  assert.equal(result, false);
  assert.deepEqual(order, []);
});
