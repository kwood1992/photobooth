'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'renderer', 'admin', 'index.html'),
  'utf8',
);
const numberInputs = [...html.matchAll(/<input[^>]*type="number"[^>]*>/g)].map((m) => m[0]);

test('integer number inputs use an integer step base', () => {
  for (const input of numberInputs) {
    const step = /step="([^"]+)"/.exec(input)?.[1];
    const min = /min="([^"]+)"/.exec(input)?.[1];
    if (step === '1') {
      assert.ok(
        min === undefined || Number.isInteger(Number(min)),
        `step=1 input has a non-integer min: ${input}`,
      );
    }
  }
});

test('photo timeout accepts integer minutes including 15', () => {
  const timeoutInput = numberInputs.find((input) => input.includes('id="timeout-minutes"'));
  assert.ok(timeoutInput, 'timeout-minutes input exists');
  assert.match(timeoutInput, /min="0"/);
  assert.match(timeoutInput, /step="1"/);
});
