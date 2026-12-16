// Keeps edits in the browser (IndexedDB) so a closed or crashed tab does not
// lose work.
//
// Two stores, both keyed by a package id derived from the original archive:
//   sessions:  { id, name, title, savedAt, count, hasOriginal, overrides: [[path, value], …] }
//   originals: { id, bytes }  the original export, so work can be resumed
//              without opening the file again.
// A session exists only while there are changes that were not downloaded:
// it is removed after a download, when every change is reverted, or when the
// user discards it.

import { DELETED } from './package.js';

const DB_NAME = 'canvastool';
const DB_VERSION = 1;
const DELAY = 300;

let dbPromise = null;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) { reject(new Error('IndexedDB is not available')); return; }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('sessions')) d.createObjectStore('sessions', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('originals')) d.createObjectStore('originals', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    dbPromise.catch(() => { dbPromise = null; });
  }
  return dbPromise;
}

// Runs fn(stores…) in one transaction; resolves with fn's request result once committed.
async function run(names, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(names, mode);
    const req = fn(...names.map((n) => t.objectStore(n)));
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transaction aborted'));
  });
}

// cyrb53: a fast 53-bit string hash.
function hash(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

// Identity of the original archive, from its size and the zip directory
// (path, CRC-32 and size of every entry). The same export opened again gets the same id.
export function packageId(pkg) {
  const parts = [String(pkg.bytes.length)];
  for (const p of pkg.originalPaths) {
    const d = pkg.zip.file(p)._data;
    parts.push(p, d && d.crc32, d && d.uncompressedSize);
  }
  return hash(parts.join('\n'));
}

export async function listSessions() {
  try {
    const all = await run(['sessions'], 'readonly', (s) => s.getAll());
    return (all || []).sort((a, b) => b.savedAt - a.savedAt);
  } catch {
    return [];
  }
}

export async function getSession(id) {
  try { return (await run(['sessions'], 'readonly', (s) => s.get(id))) || null; } catch { return null; }
}

export async function getOriginal(id) {
  const rec = await run(['originals'], 'readonly', (s) => s.get(id));
  return rec ? rec.bytes : null;
}

export async function deleteSession(id) {
  try { await run(['sessions', 'originals'], 'readwrite', (s, o) => { s.delete(id); o.delete(id); }); } catch { /* nothing to delete */ }
}

// Puts a saved session's edits into a freshly loaded package.
export function applySession(pkg, session) {
  for (const [path, value] of session.overrides) {
    pkg.overrides.set(path, value && value.deleted === true ? DELETED : value);
  }
  pkg.emit(null);
}

// Watches one package and writes its edits to IndexedDB shortly after each change.
export class Autosaver {
  constructor(pkg, { title } = {}) {
    this.pkg = pkg;
    this.id = packageId(pkg);
    this.title = title || pkg.name;
    this.timer = null;
    this.dirty = false;
    this.failed = false;      // writing failed: changes are not safe in the browser
    this.originalSaved = false;
    this.writing = Promise.resolve();
    this.saving = 0;          // writes in progress
    this.onError = null;
    this.onSaved = null;      // called after each write
    this.unsub = pkg.onChange(() => this.schedule());
  }

  // Changes are safe once written, provided the browser storage works.
  get safe() { return !this.failed && !this.dirty && !this.saving; }

  schedule() {
    this.dirty = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), DELAY);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.dirty) return this.writing;
    this.dirty = false;
    this.saving++;
    this.writing = this.writing.then(() => this.write()).catch((e) => {
      this.failed = true;
      console.warn('Autosave failed', e);
      if (this.onError) this.onError(e);
    }).finally(() => {
      this.saving--;
      if (this.onSaved) this.onSaved();
    });
    return this.writing;
  }

  async write() {
    const changed = this.pkg.changedPaths();
    if (!changed.length) { await deleteSession(this.id); this.originalSaved = false; this.failed = false; return; }
    if (!this.originalSaved) {
      // The original export is stored once, so the work can be resumed from the start page.
      try {
        await run(['originals'], 'readwrite', (o) => o.put({ id: this.id, bytes: this.pkg.bytes }));
        this.originalSaved = true;
      } catch (e) {
        console.warn('Could not keep a copy of the export in the browser', e);
      }
    }
    const overrides = [];
    for (const [path, value] of this.pkg.overrides) overrides.push([path, value === DELETED ? { deleted: true } : value]);
    await run(['sessions'], 'readwrite', (s) => s.put({
      id: this.id, name: this.pkg.name, title: this.title, savedAt: Date.now(),
      count: changed.length, hasOriginal: this.originalSaved, overrides,
    }));
    this.failed = false;
  }

  // The package was downloaded: nothing is at risk until the next edit.
  async markSaved() {
    clearTimeout(this.timer);
    this.dirty = false;
    await this.writing;
    await deleteSession(this.id);
    this.originalSaved = false;
  }

  // Stop watching; what is already saved stays saved.
  async stop() {
    this.unsub();
    await this.flush();
  }

  // Stop watching and forget the saved session.
  async discard() {
    this.unsub();
    clearTimeout(this.timer);
    this.dirty = false;
    await this.writing;
    await deleteSession(this.id);
  }
}
