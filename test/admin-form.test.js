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

test('watched folder has a browse button next to its input', () => {
  assert.match(html, /id="watched-folder"[^>]*data-path="watchedFolder"[^>]*type="text"/);
  assert.match(html, /<button(?=[^>]*id="watched-folder-btn")(?=[^>]*type="button")[^>]*>Browse/);
  const row = /<div class="folder-picker">([\s\S]*?)<\/div>/.exec(html);
  assert.ok(row, 'folder picker row exists');
  assert.match(row[1], /id="watched-folder"/);
  assert.match(row[1], /id="watched-folder-btn"/);
});

test('admin has lock and exit controls, kiosk has an admin button', () => {
  const adminHtml = html;
  assert.match(adminHtml, /id="lock-btn"/);
  assert.match(adminHtml, /id="exit-btn"/);

  const kioskHtml = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'kiosk', 'index.html'),
    'utf8',
  );
  assert.match(kioskHtml, /id="admin-button"/);
});

test('admin Email panel has Microsoft OAuth sign-in controls', () => {
  assert.match(html, /value="microsoft"/);
  assert.match(html, /id="oauth-client-id"/);
  assert.match(html, /id="oauth-tenant"/);
  assert.match(html, /id="microsoft-signin-btn"/);
  assert.match(html, /id="microsoft-signout-btn"/);
  assert.match(html, /id="microsoft-status"/);
});

test('admin provider list has Microsoft OAuth but no password-based Microsoft options', () => {
  assert.ok(!/value="o365"/.test(html));
  assert.ok(!/value="outlook"/.test(html));
  assert.match(html, /value="microsoft"/);
});

test('admin Email panel offers plain text and HTML body formats', () => {
  const select = /<select id="email-body-format"[^>]*>([\s\S]*?)<\/select>/.exec(html);
  assert.ok(select, 'body format select exists');
  assert.match(select[1], /value="text"/);
  assert.match(select[1], /value="html"/);
  assert.match(html, /id="email-body"[^>]*data-path="email\.bodyTemplate"/);
  assert.match(html, /\{\{email\}\}/);
});

test('Delivery panel exposes configurable retry delays', () => {
  assert.match(html, /id="retry-delays"[^>]*data-path="outbox\.retryDelaysMinutes"[^>]*data-list="true"/);
  assert.match(html, /id="rate-limit-fallback"[^>]*data-path="outbox\.rateLimitFallbackMinutes"/);
});

test('admin Email panel has a send test email button and recipient field', () => {
  assert.match(html, /id="test-email-to"[^>]*type="email"/);
  assert.match(html, /id="send-test-btn"[^>]*class="primary"[^>]*>Send test email</);
});

test('photo timeout accepts integer minutes including 15', () => {
  const timeoutInput = numberInputs.find((input) => input.includes('id="timeout-minutes"'));
  assert.ok(timeoutInput, 'timeout-minutes input exists');
  assert.match(timeoutInput, /min="0"/);
  assert.match(timeoutInput, /step="1"/);
});
