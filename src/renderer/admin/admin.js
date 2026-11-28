'use strict';

// Vanilla renderer for the admin panel. All persistence goes through the
// preload bridge; this file never touches Node or Electron directly.

const views = {
  unlock: document.getElementById('unlock-view'),
  setup: document.getElementById('setup-view'),
  main: document.getElementById('main-view'),
};
const settingsBlock = document.getElementById('settings-block');
const settingsMounts = {
  setup: document.getElementById('setup-settings'),
  main: document.getElementById('main-settings'),
};
const settingsMount = document.getElementById('main-settings');
const savebar = document.getElementById('savebar');
const panels = [...settingsBlock.querySelectorAll('[data-panel]')];
const tabs = [...document.querySelectorAll('.tab')];
const managePanels = [...document.querySelectorAll('[data-view-panel]')];
const manageTabs = new Set(['photos', 'outbox', 'export']);
const photoStateFilter = document.getElementById('photo-state-filter');
const statusEl = document.getElementById('status');
const unlockForm = document.getElementById('unlock-form');
const unlockPin = document.getElementById('unlock-pin');
const unlockError = document.getElementById('unlock-error');
const setupForm = document.getElementById('setup-form');
const setupPin = document.getElementById('setup-pin');
const setupConfirm = document.getElementById('setup-confirm');
const setupError = document.getElementById('setup-error');
const pinOld = document.getElementById('pin-old');
const pinNew = document.getElementById('pin-new');
const pinConfirm = document.getElementById('pin-confirm');

function bridge() {
  if (!window.booth) throw new Error('Electron bridge is unavailable');
  return window.booth;
}

function showView(name) {
  for (const [key, view] of Object.entries(views)) view.hidden = key !== name;
}

function setError(element, message) {
  element.textContent = message || '';
  element.hidden = !message;
}

function setStatus(message, kind = 'info') {
  statusEl.textContent = message || '';
  statusEl.dataset.kind = kind;
}

function getPath(object, dottedPath) {
  return dottedPath.split('.').reduce(
    (value, key) => (value == null ? undefined : value[key]),
    object,
  );
}

function setPath(object, dottedPath, value) {
  const keys = dottedPath.split('.');
  let current = object;
  for (const key of keys.slice(0, -1)) {
    if (!current[key] || typeof current[key] !== 'object') current[key] = {};
    current = current[key];
  }
  current[keys[keys.length - 1]] = value;
}

function fieldElements() {
  return [...settingsBlock.querySelectorAll('[data-path]')];
}

function megabytesToInput(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value)) return '0';
  return String(Math.round((value / (1024 * 1024)) * 100) / 100);
}

function fillForm(config) {
  for (const input of fieldElements()) {
    const value = getPath(config, input.dataset.path);
    if (input.type === 'checkbox') {
      input.checked = Boolean(value);
    } else if (input.dataset.megabytes === 'true') {
      input.value = megabytesToInput(value);
    } else {
      input.value = value == null ? '' : String(value);
    }
  }
}

function labelFor(input) {
  const label = input.id && settingsBlock.querySelector(`label[for="${input.id}"]`);
  return label ? label.textContent.replace(/\(.*?\)/g, '').trim() : input.dataset.path;
}

function validateForm() {
  for (const input of settingsBlock.querySelectorAll('input[type="number"]')) {
    const name = labelFor(input);
    if (input.value.trim() === '') throw new Error(`${name} is required`);
    const value = Number(input.value);
    if (!Number.isFinite(value)) throw new Error(`${name} must be a number`);
    if (input.min !== '' && value < Number(input.min)) throw new Error(`${name} is too small`);
    if (input.max !== '' && value > Number(input.max)) throw new Error(`${name} is too large`);
  }
}

function collectConfigPatch() {
  const patch = {};
  for (const input of fieldElements()) {
    let value;
    if (input.type === 'checkbox') {
      value = input.checked;
    } else if (input.dataset.megabytes === 'true') {
      value = Math.round(Number(input.value) * 1024 * 1024);
    } else if (input.type === 'number') {
      value = input.value.trim() === '' ? '' : Number(input.value);
    } else {
      value = input.value;
    }
    setPath(patch, input.dataset.path, value);
  }
  return patch;
}

function validatePin(pin, confirmation, label = 'PIN') {
  if (pin.length < 4) throw new Error(`${label} must be at least 4 characters`);
  if (pin !== confirmation) throw new Error(`${label} and confirmation do not match`);
}

async function saveSettings() {
  try {
    validateForm();
    const config = await bridge().setConfig(collectConfigPatch());
    fillForm(config);
    setStatus('Settings saved.', 'ok');
    return true;
  } catch (err) {
    setStatus(`Could not save settings: ${err.message}`, 'error');
    return false;
  }
}

function selectTab(name) {
  for (const tab of tabs) tab.classList.toggle('is-active', tab.dataset.tab === name);
  for (const panel of panels) panel.hidden = panel.dataset.panel !== name;

  // Management tabs share the sidebar with settings tabs but show their own
  // panel instead of the settings form and Save bar.
  const managing = manageTabs.has(name);
  settingsMount.hidden = managing;
  savebar.hidden = managing;
  for (const panel of managePanels) panel.hidden = panel.dataset.viewPanel !== name;
  if (managing) refreshView(name);
}

function refreshView(name) {
  if (name === 'photos') return refreshPhotos();
  if (name === 'outbox') return refreshOutbox();
  return Promise.resolve();
}

function makeElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = String(text);
  return element;
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

async function refreshPhotos() {
  const list = document.getElementById('photo-list');
  list.replaceChildren();
  try {
    const photos = await bridge().listAllPhotos();
    const filter = photoStateFilter.value;
    const visible = filter === 'all' ? photos : photos.filter((photo) => photo.state === filter);
    if (visible.length === 0) {
      list.appendChild(makeElement('p', 'hint', 'No photos match this filter.'));
      return;
    }
    for (const photo of visible) {
      const row = makeElement('div', 'record');
      const thumbnail = makeElement('img', 'thumb');
      thumbnail.src = `photobooth://photo/${encodeURIComponent(photo.id)}`;
      thumbnail.alt = photo.filename || 'Photo';
      row.appendChild(thumbnail);

      const info = makeElement('div', 'record-info');
      info.appendChild(makeElement('strong', null, photo.filename || photo.id));
      const claimed = photo.claimedBy ? ` — claimed by ${photo.claimedBy}` : '';
      info.appendChild(makeElement(
        'span',
        photo.state === 'active' ? 'state-active' : null,
        `State: ${photo.state || 'unknown'}${claimed}`,
      ));
      info.appendChild(makeElement('span', null, `Captured: ${formatDate(photo.capturedAt || photo.createdAt)}`));
      row.appendChild(info);

      if (photo.state !== 'active') {
        const restore = makeElement('button', 'secondary', 'Restore to gallery');
        restore.type = 'button';
        restore.addEventListener('click', () => restorePhoto(photo.id));
        row.appendChild(restore);
      }
      list.appendChild(row);
    }
  } catch (err) {
    setStatus(`Could not load photos: ${err.message}`, 'error');
  }
}

async function restorePhoto(id) {
  try {
    const photo = await bridge().restorePhoto(id);
    setStatus(`Restored ${photo.filename || id} to the gallery.`, 'ok');
    await refreshPhotos();
  } catch (err) {
    setStatus(`Could not restore photo: ${err.message}`, 'error');
  }
}

async function refreshOutbox() {
  const body = document.getElementById('outbox-rows');
  body.replaceChildren();
  try {
    const deliveries = await bridge().listDeliveries();
    if (deliveries.length === 0) {
      const cell = makeElement('td', 'hint', 'No deliveries yet.');
      cell.colSpan = 6;
      const emptyRow = makeElement('tr');
      emptyRow.appendChild(cell);
      body.appendChild(emptyRow);
      return;
    }
    for (const delivery of deliveries) {
      const row = makeElement('tr');
      row.appendChild(makeElement('td', null, delivery.email));
      row.appendChild(makeElement('td', null, delivery.status));
      row.appendChild(makeElement('td', null, delivery.attemptCount || 0));
      row.appendChild(makeElement('td', null, formatDate(delivery.sentAt)));
      row.appendChild(makeElement('td', 'last-error', delivery.lastError));

      const actions = makeElement('td', 'actions-cell');
      const resend = makeElement('button', 'secondary', 'Resend');
      resend.type = 'button';
      resend.addEventListener('click', () => resendDelivery(delivery));
      const remove = makeElement('button', 'ghost', 'Delete');
      remove.type = 'button';
      remove.addEventListener('click', () => deleteDelivery(delivery));
      actions.append(resend, remove);
      row.appendChild(actions);
      body.appendChild(row);
    }
  } catch (err) {
    setStatus(`Could not load outbox: ${err.message}`, 'error');
  }
}

async function resendDelivery(delivery) {
  const answer = window.prompt('Resend to (leave blank to keep the current address):', delivery.email || '');
  if (answer == null) return;
  const corrected = answer.trim();
  try {
    const updated = await bridge().resendDelivery(
      delivery.id,
      corrected ? { email: corrected } : {},
    );
    setStatus(`Requeued delivery to ${updated.email}.`, 'ok');
    await refreshOutbox();
  } catch (err) {
    setStatus(`Could not resend delivery: ${err.message}`, 'error');
  }
}

async function deleteDelivery(delivery) {
  if (!window.confirm(`Delete the delivery to ${delivery.email || delivery.id}?`)) return;
  try {
    await bridge().deleteDelivery(delivery.id);
    setStatus('Delivery deleted.', 'ok');
    await refreshOutbox();
  } catch (err) {
    setStatus(`Could not delete delivery: ${err.message}`, 'error');
  }
}

async function flushOutbox() {
  try {
    await bridge().flushOutbox();
    setStatus('Outbox flushed.', 'ok');
    await refreshOutbox();
  } catch (err) {
    setStatus(`Could not flush outbox: ${err.message}`, 'error');
  }
}

function showExportPath(path) {
  const result = document.getElementById('export-result');
  result.textContent = `CSV: ${path}`;
  result.hidden = false;
}

async function exportCsv() {
  try {
    const result = await bridge().exportCsv();
    showExportPath(result.path);
    setStatus(`Exported ${result.count} consent row(s).`, 'ok');
  } catch (err) {
    setStatus(`Could not export CSV: ${err.message}`, 'error');
  }
}

async function clearEvent() {
  const accepted = window.confirm(
    'Export the consent CSV and then permanently delete all photos and deliveries?',
  );
  if (!accepted) return;
  try {
    const result = await bridge().clearEvent();
    showExportPath(result.path);
    setStatus('Event cleared after exporting the consent CSV.', 'ok');
  } catch (err) {
    setStatus(`Could not clear event: ${err.message}`, 'error');
  }
}

async function enterSettings() {
  const config = await bridge().getConfig();
  fillForm(config);
  settingsMounts.main.appendChild(settingsBlock);
  selectTab('general');
  showView('main');
  setStatus('');
}

async function unlock(event) {
  event.preventDefault();
  setError(unlockError, '');
  try {
    const ok = await bridge().verifyPin(unlockPin.value);
    if (!ok) {
      setError(unlockError, 'Incorrect PIN. Please try again.');
      unlockPin.select();
      return;
    }
    unlockPin.value = '';
    await enterSettings();
  } catch (err) {
    setError(unlockError, `Could not verify PIN: ${err.message}`);
  }
}

async function finishSetup(event) {
  event.preventDefault();
  setError(setupError, '');
  try {
    validatePin(setupPin.value, setupConfirm.value);
    validateForm();
    await bridge().setPin(setupPin.value);
    await bridge().setConfig(collectConfigPatch());
    await bridge().setupComplete();
    setupPin.value = '';
    setupConfirm.value = '';
    await enterSettings();
  } catch (err) {
    setError(setupError, `Could not finish setup: ${err.message}`);
  }
}

async function changePin() {
  try {
    validatePin(pinNew.value, pinConfirm.value, 'New PIN');
    const ok = await bridge().verifyPin(pinOld.value);
    if (!ok) throw new Error('Current PIN is incorrect.');
    await bridge().setPin(pinNew.value);
    pinOld.value = '';
    pinNew.value = '';
    pinConfirm.value = '';
    setStatus('Admin PIN updated.', 'ok');
  } catch (err) {
    setStatus(`Could not change PIN: ${err.message}`, 'error');
  }
}

async function init() {
  try {
    const configured = await bridge().isConfigured();
    if (!configured) {
      // Setup shows every section at once; there is no tab bar in this view.
      for (const panel of panels) panel.hidden = false;
      settingsMounts.setup.appendChild(settingsBlock);
      fillForm(await bridge().getConfig());
      showView('setup');
      setupPin.focus();
      return;
    }
    showView('unlock');
    unlockPin.focus();
  } catch (err) {
    setError(unlockError, `Could not load settings: ${err.message}`);
    showView('unlock');
  }
}

unlockForm.addEventListener('submit', unlock);
setupForm.addEventListener('submit', finishSetup);
document.getElementById('unlock-cancel').addEventListener('click', () => {
  unlockPin.value = '';
  setError(unlockError, '');
});
document.getElementById('lock-btn').addEventListener('click', () => {
  setStatus('');
  showView('unlock');
  unlockPin.focus();
});
document.getElementById('save-btn').addEventListener('click', saveSettings);
document.getElementById('change-pin-btn').addEventListener('click', changePin);
document.getElementById('photos-refresh').addEventListener('click', refreshPhotos);
photoStateFilter.addEventListener('change', refreshPhotos);
document.getElementById('outbox-refresh').addEventListener('click', refreshOutbox);
document.getElementById('flush-btn').addEventListener('click', flushOutbox);
document.getElementById('export-btn').addEventListener('click', exportCsv);
document.getElementById('clear-event-btn').addEventListener('click', clearEvent);
for (const tab of tabs) {
  tab.addEventListener('click', () => selectTab(tab.dataset.tab));
}

init();
