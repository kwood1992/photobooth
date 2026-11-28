'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildConsentCsv, COLUMNS } = require('../src/main/export');

function parseCsv(csv) {
  const rows = [];
  let row = [];
  let current = '';
  let quoted = false;
  for (let index = 0; index < csv.length; index += 1) {
    const char = csv[index];
    if (quoted) {
      if (char === '"' && csv[index + 1] === '"') {
        current += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        current += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(current);
      current = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\n') {
        row.push(current);
        rows.push(row);
        row = [];
        current = '';
      }
    } else {
      current += char;
    }
  }
  if (current !== '' || row.length > 0) {
    row.push(current);
    rows.push(row);
  }
  return rows;
}

test('buildConsentCsv emits one row per delivery × photo with the right columns', () => {
  const photos = new Map([
    ['p1', {
      id: 'p1', filename: 'santa, 01.jpg', captureTime: '2026-11-28T10:00:00.000Z',
      hash: 'abc123', state: 'claimed',
    }],
    ['p2', {
      id: 'p2', filename: 'santa 02.jpg', captureTime: '2026-11-28T11:00:00.000Z',
      hash: 'def456', state: 'expired',
    }],
  ]);
  const deliveries = [
    {
      id: 'd1', email: 'family@example.com', consent: true,
      consentText: 'I said "yes", truly',
      createdAt: '2026-11-28T12:00:00.000Z', sentAt: null, photoIds: ['p1', 'p2'],
    },
    {
      id: 'd2', email: 'solo@example.com', consent: false, consentText: '',
      createdAt: '2026-11-28T13:00:00.000Z',
      sentAt: '2026-11-28T13:05:00.000Z', photoIds: [],
    },
  ];

  const csv = buildConsentCsv(deliveries, photos);
  assert.ok(csv.endsWith('\n'));
  const rows = parseCsv(csv);
  assert.deepEqual(rows[0], COLUMNS);
  assert.equal(rows.length, 4); // 2 photos + 1 empty-delivery row + header
  assert.deepEqual(rows[1], [
    'd1', 'family@example.com', 'true', 'I said "yes", truly',
    '2026-11-28T12:00:00.000Z', '', 'p1', 'santa, 01.jpg',
    '2026-11-28T10:00:00.000Z', 'abc123', 'claimed',
  ]);
  assert.deepEqual(rows[2], [
    'd1', 'family@example.com', 'true', 'I said "yes", truly',
    '2026-11-28T12:00:00.000Z', '', 'p2', 'santa 02.jpg',
    '2026-11-28T11:00:00.000Z', 'def456', 'expired',
  ]);
  assert.deepEqual(rows[3], [
    'd2', 'solo@example.com', 'false', '', '2026-11-28T13:00:00.000Z',
    '2026-11-28T13:05:00.000Z', '', '', '', '', '',
  ]);
  assert.match(csv, /"santa, 01\.jpg"/);
  assert.match(csv, /"I said ""yes"", truly"/);
});

test('buildConsentCsv quotes embedded newlines and tolerates plain objects', () => {
  const csv = buildConsentCsv([{
    id: 'd3', email: 'a@b', consent: false, consentText: 'line1\nline2',
    createdAt: 'now', sentAt: null, photoIds: ['missing'],
  }], { missing: { filename: 'kept.jpg' } });

  assert.match(csv, /"line1\nline2"/);
  assert.match(csv, /,missing,kept\.jpg,,,/);
  assert.equal(parseCsv(csv).length, 2);
});
