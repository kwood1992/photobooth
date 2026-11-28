'use strict';

const gallery = document.getElementById('gallery');
const emptyState = document.getElementById('empty-state');
const photos = [];

function photoTime(photo) {
  const time = Date.parse(photo.capturedAt || photo.createdAt || '');
  return Number.isFinite(time) ? time : 0;
}

function createCard(photo) {
  const card = document.createElement('figure');
  card.className = 'photo-card';

  const img = document.createElement('img');
  img.className = 'photo';
  img.src = `photobooth://photo/${encodeURIComponent(photo.id)}`;
  img.alt = photo.filename || 'Photo';
  img.loading = 'lazy';

  const caption = document.createElement('figcaption');
  caption.textContent = photo.filename || '';

  card.append(img, caption);
  return card;
}

function render() {
  const ordered = [...photos].sort((a, b) => photoTime(b) - photoTime(a));
  gallery.replaceChildren(...ordered.map(createCard));
  emptyState.hidden = ordered.length > 0;
}

function addPhotos(incoming) {
  const known = new Set(photos.map((photo) => photo.id));
  let added = 0;
  for (const photo of Array.isArray(incoming) ? incoming : [incoming]) {
    if (photo && photo.id && !known.has(photo.id)) {
      photos.push(photo);
      known.add(photo.id);
      added += 1;
    }
  }
  if (added > 0) render();
}

async function init() {
  if (typeof window.booth?.onPhotosAdded === 'function') {
    window.booth.onPhotosAdded(addPhotos);
  }
  if (typeof window.booth?.listPhotos === 'function') {
    try {
      addPhotos(await window.booth.listPhotos());
    } catch (err) {
      console.error('[photobooth] Could not load photos:', err);
    }
  }
  render();
}

init();
