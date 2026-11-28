'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  PRESETS,
  GUIDES,
  presetFor,
  guideFor,
  tlsMismatchError,
} = require('../src/renderer/admin/providers');

function adminHtml() {
  return fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'admin', 'index.html'),
    'utf8',
  );
}

function providerOptions() {
  return [...adminHtml().matchAll(/<option value="([^"]+)">/g)]
    .map((match) => match[1]);
}

test('every provider shown in the admin UI has a preset and a guide', () => {
  const options = providerOptions().filter((value) => (
    Object.prototype.hasOwnProperty.call(PRESETS, value)
  ));
  assert.ok(options.length >= 7);
  for (const provider of options) {
    const preset = presetFor(provider);
    assert.equal(typeof preset.note, 'string');
    assert.ok(preset.note.length > 0, `${provider} needs a short note`);
    assert.equal(typeof preset.port, 'number');

    const guide = guideFor(provider);
    assert.equal(typeof guide.title, 'string');
    assert.ok(guide.title.length > 0, `${provider} needs a guide title`);
    assert.ok(Array.isArray(guide.steps) && guide.steps.length > 0, `${provider} needs guide steps`);
    assert.equal(typeof guide.warning, 'string');
    assert.ok(guide.warning.length > 0, `${provider} needs a warning`);
  }
});

test('admin Email panel has a mount point for the provider guide', () => {
  assert.match(adminHtml(), /id="provider-guide"/);
});

test('password-based Microsoft providers are no longer offered', () => {
  const options = providerOptions();
  for (const retired of ['o365', 'outlook']) {
    assert.equal(PRESETS[retired], undefined);
    assert.equal(GUIDES[retired], undefined);
    assert.ok(!options.includes(retired));
  }
  assert.ok(options.includes('microsoft'));
});

test('Gmail guide explains App Passwords and the 16-character rule', () => {
  const guide = guideFor('gmail');
  const text = `${guide.steps.join(' ')} ${guide.warning}`;
  assert.match(text, /2-Step Verification/i);
  assert.match(text, /16 characters/i);
  assert.match(text, /spaces are not part of the password/i);
  assert.match(text, /normal Google sign-in password/i);
  assert.match(text, /setting that you are looking for is not available/i);
  assert.match(text, /passkey or security key/i);
});

test('SES guide distinguishes SMTP credentials from AWS login keys', () => {
  const text = guideFor('ses').steps.join(' ');
  assert.match(text, /different from your AWS login access keys/i);
  assert.match(text, /email-smtp\.<region>\.amazonaws\.com/);
});

test('SendGrid guide states the literal apikey username', () => {
  const text = guideFor('sendgrid').steps.join(' ');
  assert.match(text, /literally “apikey”/i);
  assert.match(text, /API key itself/i);
});

test('Microsoft guide explains app registration, redirect URI and SMTP.Send', () => {
  const guide = guideFor('microsoft');
  const text = `${guide.steps.join(' ')} ${guide.warning}`;
  assert.match(text, /App registration/i);
  assert.match(text, /http:\/\/localhost\/callback/);
  assert.match(text, /SMTP\.Send/);
  assert.match(text, /smtp-mail\.outlook\.com/);
  assert.match(text, /smtp\.office365\.com/);
  assert.match(text, /No password is used/i);
});

test('unknown providers fall back to custom SMTP preset and guide', () => {
  assert.equal(presetFor('not-a-provider'), PRESETS.smtp);
  assert.equal(guideFor('not-a-provider'), GUIDES.smtp);
});

test('TLS/port combinations that cause WRONG_VERSION_NUMBER are rejected', () => {
  assert.match(tlsMismatchError(587, true), /Port 587/);
  assert.match(tlsMismatchError(465, false), /Port 465/);
  assert.equal(tlsMismatchError(587, false), null);
  assert.equal(tlsMismatchError(465, true), null);
});
