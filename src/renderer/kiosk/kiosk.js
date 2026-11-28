'use strict';

const guestFlow = window.GuestFlow;

const IDLE_MS = 60_000;
const DEFAULT_CONSENT_WORDING = 'I give permission to use these photos on social media and for marketing (on behalf of myself and any minors in the photo).';

const screens = {
  browse: document.getElementById('screen-browse'),
  deliver: document.getElementById('screen-deliver'),
  confirm: document.getElementById('screen-confirm'),
  done: document.getElementById('screen-done'),
};
const gallery = document.getElementById('gallery');
const emptyState = document.getElementById('empty-state');
const selectionCount = document.getElementById('selection-count');
const clearButton = document.getElementById('clear-button');
const sendButton = document.getElementById('send-button');
const deliverForm = document.getElementById('deliver-form');
const emailInput = document.getElementById('email-input');
const consentRow = document.getElementById('consent-row');
const consentInput = document.getElementById('consent-input');
const consentWording = document.getElementById('consent-wording');
const formError = document.getElementById('form-error');
const deliverBack = document.getElementById('deliver-back');
const confirmForm = document.getElementById('confirm-form');
const confirmCount = document.getElementById('confirm-count');
const confirmEmail = document.getElementById('confirm-email');
const confirmBack = document.getElementById('confirm-back');
const confirmButton = document.getElementById('confirm-button');
const doneMessage = document.getElementById('done-message');
const nextGuestButton = document.getElementById('next-guest-button');
const notice = document.getElementById('notice');

const photos = [];
const selected = new Set();
let config = null;
let state = 'browse';
let busy = false;
let idleTimer = null;

function photoTime(photo) {
  const time = Date.parse(photo.capturedAt || photo.createdAt || '');
  return Number.isFinite(time) ? time : 0;
}

function createCard(photo) {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'photo-card';
  card.dataset.photoId = photo.id;
  card.dataset.filename = photo.filename || 'photo';

  const img = document.createElement('img');
  img.className = 'photo';
  img.src = `photobooth://photo/${encodeURIComponent(photo.id)}`;
  img.alt = '';
  img.loading = 'lazy';
  img.draggable = false;

  const caption = document.createElement('span');
  caption.className = 'caption';
  caption.textContent = photo.filename || '';

  const check = document.createElement('span');
  check.className = 'checkmark';
  check.setAttribute('aria-hidden', 'true');
  check.textContent = '✓';

  card.append(img, caption, check);
  return card;
}

function renderGallery() {
  const ordered = [...photos].sort((a, b) => photoTime(b) - photoTime(a));
  gallery.replaceChildren(emptyState, ...ordered.map(createCard));
  emptyState.hidden = ordered.length > 0;
  renderSelection();
}

function renderSelection() {
  const count = selected.size;
  selectionCount.textContent = `${count} selected`;
  clearButton.disabled = count === 0 || busy;
  sendButton.disabled = count === 0 || busy;
  for (const card of gallery.querySelectorAll('.photo-card')) {
    const active = selected.has(card.dataset.photoId);
    card.classList.toggle('is-selected', active);
    card.setAttribute('aria-pressed', String(active));
    card.setAttribute(
      'aria-label',
      `${active ? 'Deselect' : 'Select'} ${card.dataset.filename || 'photo'}`,
    );
  }
}

function pruneSelection() {
  const available = new Set(photos.map((photo) => photo.id));
  for (const id of selected) {
    if (!available.has(id)) selected.delete(id);
  }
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
  if (added > 0) renderGallery();
}

// Replaces the gallery from the store so claimed photos disappear after a send.
function replacePhotos(incoming) {
  photos.length = 0;
  const known = new Set();
  for (const photo of Array.isArray(incoming) ? incoming : [incoming]) {
    if (photo && photo.id && !known.has(photo.id)) {
      photos.push(photo);
      known.add(photo.id);
    }
  }
  pruneSelection();
  renderGallery();
}

async function refreshPhotos() {
  if (typeof window.booth?.listPhotos !== 'function') return;
  try {
    replacePhotos(await window.booth.listPhotos());
  } catch (err) {
    console.error('[photobooth] Could not load photos:', err);
  }
}

function applyConsentConfig() {
  const consent = (config && config.consent) || {};
  consentRow.hidden = consent.enabled === false;
  consentWording.textContent = typeof consent.wording === 'string' && consent.wording.trim()
    ? consent.wording
    : DEFAULT_CONSENT_WORDING;
  consentInput.checked = false;
}

function showNotice(message) {
  notice.textContent = message;
  notice.hidden = false;
}

function hideNotice() {
  notice.hidden = true;
  notice.textContent = '';
}

function showFormError(message) {
  formError.textContent = message;
  formError.hidden = false;
}

function setState(next) {
  state = next;
  for (const [name, screen] of Object.entries(screens)) screen.hidden = name !== next;
  formError.hidden = true;
  if (next === 'deliver') {
    emailInput.focus();
  } else if (next === 'confirm') {
    const count = selected.size;
    confirmCount.textContent = `${count} ${count === 1 ? 'photo' : 'photos'}`;
    confirmEmail.textContent = emailInput.value.trim();
    confirmButton.focus();
  } else if (next === 'done') {
    nextGuestButton.focus();
  }
}

// A new guest always starts with a clean slate.
function resetFlow() {
  selected.clear();
  emailInput.value = '';
  consentInput.checked = false;
  hideNotice();
  setState('browse');
}

function goBack() {
  setState(guestFlow.backTarget(state));
}

function toggleSelection(id) {
  if (state !== 'browse' || busy) return;
  if (selected.has(id)) selected.delete(id);
  else selected.add(id);
  renderSelection();
}

function submitDeliver() {
  if (state !== 'deliver' || busy) return;
  const email = emailInput.value.trim();
  if (!guestFlow.isValidEmail(email)) {
    showFormError('Please enter a valid email address, for example name@example.com.');
    emailInput.focus();
    return;
  }
  formError.hidden = true;
  hideNotice();
  setState('confirm');
}

function setConfirmBusy(value) {
  busy = value;
  confirmButton.disabled = value;
  confirmBack.disabled = value;
  renderSelection();
}

async function submitDelivery() {
  if (state !== 'confirm' || busy) return;

  let payload;
  try {
    payload = guestFlow.buildDeliveryPayload({
      email: emailInput.value,
      consent: consentRow.hidden ? false : consentInput.checked,
      photoIds: [...selected],
    });
  } catch (err) {
    setState('deliver');
    showFormError(err.message);
    emailInput.focus();
    return;
  }

  if (typeof window.booth?.createDelivery !== 'function') {
    selected.clear();
    setState('browse');
    showNotice('Sending is not available right now. Please tell an attendant.');
    return;
  }

  setConfirmBusy(true);
  try {
    await window.booth.createDelivery(payload);
    doneMessage.textContent = window.GuestFlow.deliveryStatusMessage({ email: payload.email, config });
    selected.clear();
    emailInput.value = '';
    consentInput.checked = false;
    hideNotice();
    setState('done');
    await refreshPhotos();
  } catch (err) {
    selected.clear();
    setState('browse');
    showNotice(`Could not send your photos: ${err?.message || 'please try again'}.`);
    refreshPhotos();
  } finally {
    setConfirmBusy(false);
    armIdleTimer();
  }
}

function armIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (busy) {
      armIdleTimer();
      return;
    }
    resetFlow();
    refreshPhotos();
    armIdleTimer();
  }, IDLE_MS);
}

function onActivity() {
  armIdleTimer();
}

gallery.addEventListener('click', (event) => {
  const card = event.target.closest('.photo-card');
  if (card) toggleSelection(card.dataset.photoId);
});
clearButton.addEventListener('click', () => {
  selected.clear();
  renderSelection();
});
sendButton.addEventListener('click', () => {
  if (selected.size > 0) setState('deliver');
});
deliverForm.addEventListener('submit', (event) => {
  event.preventDefault();
  submitDeliver();
});
deliverBack.addEventListener('click', goBack);
confirmForm.addEventListener('submit', (event) => {
  event.preventDefault();
  submitDelivery();
});
confirmBack.addEventListener('click', goBack);
nextGuestButton.addEventListener('click', () => {
  resetFlow();
  refreshPhotos();
});
document.getElementById('admin-button').addEventListener('click', async () => {
  try {
    await window.booth.openAdmin();
  } catch (err) {
    console.error('[photobooth] Could not open admin:', err);
  }
});
document.addEventListener('pointerdown', onActivity, { passive: true });
document.addEventListener('keydown', onActivity);

async function init() {
  if (typeof window.booth?.getConfig === 'function') {
    try {
      config = await window.booth.getConfig();
    } catch (err) {
      console.error('[photobooth] Could not load config:', err);
    }
  }
  applyConsentConfig();
  if (typeof window.booth?.onPhotosAdded === 'function') {
    window.booth.onPhotosAdded(addPhotos);
  }
  await refreshPhotos();
  resetFlow();
  armIdleTimer();
}

init();
