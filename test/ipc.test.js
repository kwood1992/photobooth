'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { newestFirst } = require('../src/main/ipc');

test('newestFirst sorts by capturedAt, falling back to createdAt', () => {
  const photos = [
    { id: 'old', capturedAt: '2026-11-27T09:00:00.000Z', createdAt: '2026-11-28T09:00:00.000Z' },
    { id: 'no-exif-new', capturedAt: null, createdAt: '2026-11-28T10:00:00.000Z' },
    { id: 'new', capturedAt: '2026-11-28T11:00:00.000Z', createdAt: '2026-11-28T08:00:00.000Z' },
    { id: 'unknown', capturedAt: null, createdAt: null },
  ];

  assert.deepEqual(newestFirst(photos).map((photo) => photo.id), [
    'new', 'no-exif-new', 'old', 'unknown',
  ]);
  assert.equal(photos[0].id, 'old'); // does not mutate its input
});
