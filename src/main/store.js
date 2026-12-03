'use strict';

// Pure Node store: no Electron imports so it can be used from node:test.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const PHOTO_STATES = ['active', 'claimed', 'expired'];

// active -> claimed (a delivery took it) or expired (timeout)
// claimed -> active (released) or expired (timeout)
// expired -> active (restored from backup)
const ALLOWED_TRANSITIONS = {
  active: ['claimed', 'expired'],
  claimed: ['active', 'expired'],
  expired: ['active'],
};

function emptyData() {
  return { config: {}, photos: [], deliveries: [] };
}

function nowIso() {
  return new Date().toISOString();
}

function matches(item, filter) {
  if (filter == null) return true;
  if (typeof filter === 'function') return filter(item);
  if (typeof filter !== 'object') {
    throw new TypeError('Filter must be an object or a predicate function');
  }
  return Object.entries(filter).every(([key, value]) => item[key] === value);
}

class Store {
  /**
   * @param {string} filePath explicit path to the JSON file (injected by the caller)
   */
  constructor(filePath) {
    if (typeof filePath !== 'string' || filePath.length === 0) {
      throw new TypeError('Store requires a file path');
    }
    this.filePath = filePath;
    this.tmpPath = `${filePath}.tmp`;
    this.data = emptyData();
    this.load();
  }

  load() {
    let raw;
    try {
      raw = fs.readFileSync(this.filePath, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        this.data = emptyData();
        return this.data;
      }
      this._recover(err);
      return this.data;
    }

    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Store file must contain a JSON object');
      }
      this.data = {
        config: parsed.config && typeof parsed.config === 'object' && !Array.isArray(parsed.config)
          ? parsed.config
          : {},
        photos: Array.isArray(parsed.photos) ? parsed.photos : [],
        deliveries: Array.isArray(parsed.deliveries) ? parsed.deliveries : [],
      };
    } catch (err) {
      this._recover(err);
    }
    return this.data;
  }

  // Back up an unreadable/corrupt file rather than crashing on startup.
  _recover(err) {
    const backupPath = `${this.filePath}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(this.filePath, backupPath);
      console.warn(`[store] Corrupt data backed up to ${backupPath}: ${err.message}`);
    } catch (renameErr) {
      console.warn(`[store] Could not back up ${this.filePath}: ${renameErr.message}`);
    }
    this.data = emptyData();
  }

  // Write to a temp file, then atomically replace the target.
  save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.tmpPath, `${JSON.stringify(this.data, null, 2)}\n`, 'utf8');
    fs.renameSync(this.tmpPath, this.filePath);
    return this.filePath;
  }

  getConfig() {
    return { ...this.data.config };
  }

  setConfig(patch) {
    if (!patch || typeof patch !== 'object') throw new TypeError('Config patch must be an object');
    Object.assign(this.data.config, patch);
    this.save();
    return this.getConfig();
  }

  addPhoto(meta = {}) {
    if (!meta || typeof meta !== 'object') throw new TypeError('Photo metadata must be an object');
    if (typeof meta.filename !== 'string' || !meta.filename.trim()) {
      throw new TypeError('photo.filename is required');
    }
    if (typeof meta.path !== 'string' || !meta.path.trim()) {
      throw new TypeError('photo.path is required');
    }

    const timestamp = nowIso();
    const photo = {
      id: randomUUID(),
      filename: meta.filename,
      path: meta.path,
      hash: meta.hash ?? null,
      width: Number.isFinite(meta.width) ? meta.width : null,
      height: Number.isFinite(meta.height) ? meta.height : null,
      capturedAt: meta.capturedAt ?? timestamp,
      state: 'active',
      claimedBy: null,
      createdAt: timestamp,
    };
    this.data.photos.push(photo);
    this.save();
    return this._copy(photo);
  }

  setPhotoState(id, state, claimedBy) {
    if (!PHOTO_STATES.includes(state)) {
      throw new TypeError(`Invalid photo state: ${state}`);
    }
    const photo = this._findPhoto(id);
    if (photo.state === state) return this._copy(photo); // idempotent

    if (!ALLOWED_TRANSITIONS[photo.state].includes(state)) {
      throw new Error(`Cannot transition photo ${id} from ${photo.state} to ${state}`);
    }
    if (state === 'claimed' && (typeof claimedBy !== 'string' || !claimedBy.trim())) {
      throw new TypeError('claimedBy is required when claiming a photo');
    }

    photo.state = state;
    photo.claimedBy = state === 'claimed' ? claimedBy : null;
    this.save();
    return this._copy(photo);
  }

  restorePhoto(id) {
    return this.setPhotoState(id, 'active');
  }

  // Writing XMP into a JPEG changes its bytes, so the stored hash must follow
  // or the watcher would treat the file as a new photo after a restart.
  updatePhotoHash(id, hash) {
    if (typeof hash !== 'string' || !hash.trim()) {
      throw new TypeError('photo.hash must be a non-empty string');
    }
    const photo = this._findPhoto(id);
    photo.hash = hash;
    this.save();
    return this._copy(photo);
  }

  addDelivery({ email, consent, consentText, photoIds, kind } = {}) {
    if (typeof email !== 'string' || !email.trim()) {
      throw new TypeError('delivery.email is required');
    }
    if (kind != null && kind !== 'delivery' && kind !== 'test') {
      throw new TypeError('delivery.kind must be delivery or test');
    }
    if (typeof consent !== 'boolean') {
      throw new TypeError('delivery.consent must be a boolean');
    }
    if (photoIds != null && !Array.isArray(photoIds)) {
      throw new TypeError('delivery.photoIds must be an array');
    }

    const delivery = {
      id: randomUUID(),
      email,
      consent,
      consentText: consentText ?? '',
      photoIds: photoIds ? [...photoIds] : [],
      kind: kind || 'delivery',
      status: 'queued',
      attemptCount: 0,
      lastError: null,
      nextRetryAt: null,
      createdAt: nowIso(),
      sentAt: null,
    };
    this.data.deliveries.push(delivery);
    this.save();
    return this._copy(delivery);
  }

  updateDelivery(id, patch = {}) {
    const delivery = this._findDelivery(id);
    if (!patch || typeof patch !== 'object') throw new TypeError('Delivery patch must be an object');

    // Identity and creation time are immutable.
    const { id: _id, createdAt: _createdAt, ...changes } = patch;
    if (Object.keys(changes).length > 0) {
      Object.assign(delivery, changes);
      this.save();
    }
    return this._copy(delivery);
  }

  // Admin event management. These are additive: existing reads/writes above
  // keep their original behaviour.
  deleteDelivery(id) {
    const index = this.data.deliveries.findIndex((item) => item.id === id);
    if (index === -1) throw new Error(`Delivery not found: ${id}`);
    const [removed] = this.data.deliveries.splice(index, 1);
    this.save();
    return this._copy(removed);
  }

  deletePhoto(id) {
    const index = this.data.photos.findIndex((item) => item.id === id);
    if (index === -1) throw new Error(`Photo not found: ${id}`);
    const [removed] = this.data.photos.splice(index, 1);
    this.save();
    return this._copy(removed);
  }

  // Used by "clear event": everything goes except the operator's settings.
  clearEvent() {
    const removed = { photos: this.data.photos.length, deliveries: this.data.deliveries.length };
    this.data.photos = [];
    this.data.deliveries = [];
    this.save();
    return removed;
  }

  listPhotos(filter) {
    return this.data.photos.filter((photo) => matches(photo, filter)).map((photo) => this._copy(photo));
  }

  listActivePhotos() {
    return this.listPhotos({ state: 'active' });
  }

  listDeliveries(filter) {
    return this.data.deliveries
      .filter((delivery) => matches(delivery, filter))
      .map((delivery) => this._copy(delivery));
  }

  getPhoto(id) {
    const photo = this.data.photos.find((item) => item.id === id);
    return photo ? this._copy(photo) : null;
  }

  getDelivery(id) {
    const delivery = this.data.deliveries.find((item) => item.id === id);
    return delivery ? this._copy(delivery) : null;
  }

  _findPhoto(id) {
    const photo = this.data.photos.find((item) => item.id === id);
    if (!photo) throw new Error(`Photo not found: ${id}`);
    return photo;
  }

  _findDelivery(id) {
    const delivery = this.data.deliveries.find((item) => item.id === id);
    if (!delivery) throw new Error(`Delivery not found: ${id}`);
    return delivery;
  }

  _copy(item) {
    return Array.isArray(item.photoIds)
      ? { ...item, photoIds: [...item.photoIds] }
      : { ...item };
  }
}

function createStore(filePath) {
  return new Store(filePath);
}

module.exports = { Store, createStore, PHOTO_STATES };
