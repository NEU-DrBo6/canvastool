// A Canvas export (.imscc) held in memory.
//
// The original archive is never modified. Edits live in `overrides`, keyed by
// path. When the package is written out, the original archive is re-opened and
// only the overridden entries are replaced, so every untouched file keeps its
// exact original bytes (JSZip reuses the stored compressed data), its name,
// its position in the archive and its timestamp.

export const DELETED = Symbol('deleted');

function getJSZip() {
  const JSZip = globalThis.JSZip;
  if (!JSZip) throw new Error('JSZip is not loaded');
  return JSZip;
}

async function toUint8(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (input && typeof input.arrayBuffer === 'function') return new Uint8Array(await input.arrayBuffer());
  throw new Error('Unsupported input');
}

export class CanvasPackage {
  static async load(input, name = 'course.imscc') {
    const bytes = await toUint8(input);
    // createFolders:false: do not invent directory entries that were not in the original.
    const zip = await getJSZip().loadAsync(bytes, { createFolders: false });
    if (!zip.file('imsmanifest.xml')) {
      throw new Error('This file is not a Canvas/Common Cartridge export: imsmanifest.xml is missing.');
    }
    return new CanvasPackage(name, bytes, zip);
  }

  constructor(name, bytes, zip) {
    this.name = name;
    this.bytes = bytes;
    this.zip = zip;
    this.originalPaths = [];
    zip.forEach((p, f) => { if (!f.dir) this.originalPaths.push(p); });
    this.originalSet = new Set(this.originalPaths);
    this.overrides = new Map();
    this.textCache = new Map(); // original text by path
    this.listeners = new Set();
  }

  // A second view over the same original archive, with a copy of the edits.
  clone(name = this.name) {
    const p = new CanvasPackage(name, this.bytes, this.zip);
    p.textCache = this.textCache;
    for (const [k, v] of this.overrides) p.overrides.set(k, v);
    return p;
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(path) { for (const fn of this.listeners) fn(path); }

  // Current list of paths: original order, minus deletions, plus additions at the end.
  get paths() {
    const out = this.originalPaths.filter((p) => this.overrides.get(p) !== DELETED);
    for (const [p, v] of this.overrides) if (!this.originalSet.has(p) && v !== DELETED) out.push(p);
    return out;
  }

  has(path) {
    const o = this.overrides.get(path);
    if (o === DELETED) return false;
    return o !== undefined || this.originalSet.has(path);
  }

  hasOriginal(path) { return this.originalSet.has(path); }

  async readOriginalText(path) {
    if (!this.originalSet.has(path)) return null;
    if (!this.textCache.has(path)) this.textCache.set(path, await this.zip.file(path).async('string'));
    return this.textCache.get(path);
  }

  async readOriginalBytes(path) {
    if (!this.originalSet.has(path)) return null;
    return this.zip.file(path).async('uint8array');
  }

  async readText(path) {
    const o = this.overrides.get(path);
    if (o === DELETED) return null;
    if (typeof o === 'string') return o;
    if (o instanceof Uint8Array) return new TextDecoder().decode(o);
    return this.readOriginalText(path);
  }

  async readBytes(path) {
    const o = this.overrides.get(path);
    if (o === DELETED) return null;
    if (typeof o === 'string') return new TextEncoder().encode(o);
    if (o instanceof Uint8Array) return o;
    return this.readOriginalBytes(path);
  }

  async setText(path, text) {
    if (this.originalSet.has(path) && (await this.readOriginalText(path)) === text) {
      this.overrides.delete(path);
    } else {
      this.overrides.set(path, text);
    }
    this.emit(path);
  }

  setBytes(path, bytes) {
    this.overrides.set(path, bytes);
    this.emit(path);
  }

  remove(path) {
    if (this.originalSet.has(path)) this.overrides.set(path, DELETED);
    else this.overrides.delete(path);
    this.emit(path);
  }

  revert(path) {
    this.overrides.delete(path);
    this.emit(path);
  }

  revertAll() {
    this.overrides.clear();
    this.emit(null);
  }

  isModified(path) { return this.overrides.has(path); }

  changedPaths() { return Array.from(this.overrides.keys()); }

  // Cheap identity of an untouched original entry (CRC-32 + size from the zip directory).
  fingerprint(path) {
    if (this.overrides.has(path) || !this.originalSet.has(path)) return null;
    const d = this.zip.file(path)._data;
    if (d && typeof d.crc32 === 'number' && typeof d.uncompressedSize === 'number') {
      return d.crc32 + ':' + d.uncompressedSize;
    }
    return null;
  }

  size(path) {
    const o = this.overrides.get(path);
    if (o === DELETED) return 0;
    if (typeof o === 'string') return new TextEncoder().encode(o).length;
    if (o instanceof Uint8Array) return o.length;
    const d = this.originalSet.has(path) && this.zip.file(path)._data;
    return d && typeof d.uncompressedSize === 'number' ? d.uncompressedSize : 0;
  }

  // Writes the package. type: 'blob' (browser) or 'uint8array'.
  async generate({ type = 'blob', onProgress } = {}) {
    const JSZip = getJSZip();
    const out = await JSZip.loadAsync(this.bytes, { createFolders: false });
    for (const [path, value] of this.overrides) {
      if (value === DELETED) { out.remove(path); continue; }
      const existing = out.file(path);
      const opts = existing ? { date: existing.date } : {};
      if (typeof value === 'string') out.file(path, value, opts);
      else out.file(path, value, { ...opts, binary: true });
    }
    return out.generateAsync(
      { type, compression: 'DEFLATE', compressionOptions: { level: 6 }, mimeType: 'application/zip' },
      onProgress ? (m) => onProgress(m.percent) : undefined,
    );
  }
}
