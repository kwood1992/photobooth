'use strict';

// Pure Node CSV builder: no Electron imports so it can be used from node:test.
// Deliveries are joined to photos by id; a delivery with no photos still gets
// one row with empty photo columns so consent records are never lost.

const COLUMNS = [
  'deliveryId',
  'email',
  'consent',
  'consentText',
  'createdAt',
  'sentAt',
  'photoId',
  'filename',
  'captureTime',
  'sha256',
  'state',
];

function cell(value) {
  if (value == null) return '';
  const text = typeof value === 'string' ? value : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function lookupPhoto(photoById, id) {
  if (!photoById) return null;
  if (typeof photoById.get === 'function') return photoById.get(id) || null;
  return photoById[id] || null;
}

function buildConsentCsv(deliveries, photoById) {
  if (!Array.isArray(deliveries)) throw new TypeError('deliveries must be an array');

  const lines = [COLUMNS.join(',')];
  for (const delivery of deliveries) {
    const photoIds = Array.isArray(delivery.photoIds) ? delivery.photoIds : [];
    for (const id of photoIds.length > 0 ? photoIds : [null]) {
      const photo = id == null ? null : lookupPhoto(photoById, id);
      lines.push([
        delivery.id,
        delivery.email,
        delivery.consent,
        delivery.consentText,
        delivery.createdAt,
        delivery.sentAt,
        photo && photo.id ? photo.id : id,
        photo && photo.filename,
        photo && photo.captureTime,
        photo && photo.hash,
        photo && photo.state,
      ].map(cell).join(','));
    }
  }
  return `${lines.join('\n')}\n`;
}

module.exports = { buildConsentCsv, COLUMNS };
