'use strict';

// Token persistence for Microsoft OAuth. Access/refresh tokens never go into
// booth.json; they live in a separate file encrypted with Electron's
// safeStorage where the OS keychain is available.

const fs = require('node:fs');
const path = require('node:path');

function encodeTokens(tokens, safeStorage) {
  const json = JSON.stringify(tokens);
  if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function'
      && safeStorage.isEncryptionAvailable()) {
    return { version: 1, encrypted: true, data: safeStorage.encryptString(json).toString('base64') };
  }
  // Fallback for Linux/WSL installs without an unlocked keyring. Kept separate
  // from the encrypted flag so the admin UI can warn the operator.
  return { version: 1, encrypted: false, data: Buffer.from(json, 'utf8').toString('base64') };
}

function decodeTokens(record, safeStorage) {
  if (!record || typeof record !== 'object') return null;
  const buffer = Buffer.from(String(record.data || ''), 'base64');
  let json;
  if (record.encrypted) {
    if (!safeStorage || typeof safeStorage.decryptString !== 'function') {
      throw new Error('Microsoft token is encrypted but OS keychain access is unavailable');
    }
    json = safeStorage.decryptString(buffer).toString('utf8');
  } else {
    json = buffer.toString('utf8');
  }
  const tokens = JSON.parse(json);
  return tokens && typeof tokens === 'object' ? tokens : null;
}

function createOAuthStore({ filePath, safeStorage, fileSystem = fs } = {}) {
  if (!filePath) throw new TypeError('filePath is required');

  function read() {
    try {
      if (!fileSystem.existsSync(filePath)) return null;
      return decodeTokens(JSON.parse(fileSystem.readFileSync(filePath, 'utf8')), safeStorage);
    } catch (err) {
      throw new Error(`Could not read Microsoft sign-in: ${err.message}`);
    }
  }

  function write(tokens) {
    if (!tokens || typeof tokens !== 'object') throw new TypeError('tokens must be an object');
    const record = encodeTokens(tokens, safeStorage);
    fileSystem.mkdirSync(path.dirname(filePath), { recursive: true });
    const temp = `${filePath}.${process.pid}.tmp`;
    fileSystem.writeFileSync(temp, JSON.stringify(record), { mode: 0o600 });
    fileSystem.renameSync(temp, filePath);
    return record;
  }

  function clear() {
    try {
      fileSystem.unlinkSync(filePath);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  function status() {
    try {
      const raw = fileSystem.existsSync(filePath)
        ? JSON.parse(fileSystem.readFileSync(filePath, 'utf8'))
        : null;
      return { hasTokens: Boolean(raw && raw.data), encrypted: Boolean(raw && raw.encrypted) };
    } catch {
      return { hasTokens: false, encrypted: false };
    }
  }

  return { filePath, read, write, clear, status };
}

module.exports = { encodeTokens, decodeTokens, createOAuthStore };
