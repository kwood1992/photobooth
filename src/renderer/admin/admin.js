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
const panels = [...settingsBlock.querySelectorAll('[data-panel]')];
const tabs = [...document.querySelectorAll('.tab')];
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
for (const tab of tabs) {
  tab.addEventListener('click', () => selectTab(tab.dataset.tab));
}

init();
