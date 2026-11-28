'use strict';

const gallery = document.getElementById('gallery');

async function renderGallery() {
  const photos = typeof window.booth?.listPhotos === 'function'
    ? await window.booth.listPhotos()
    : [];

  gallery.replaceChildren();
  if (photos.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = 'No photos yet';
    gallery.appendChild(empty);
    return;
  }

  for (const photo of photos) {
    const img = document.createElement('img');
    img.className = 'photo';
    img.src = `file://${photo.path}`;
    img.alt = photo.filename;
    gallery.appendChild(img);
  }
}

renderGallery();
