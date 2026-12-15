// Compares two packages (A = base, B = other version) file by file, and
// builds a merged package: A plus the changes from B that were accepted.

import { isTextPath, bytesEqual } from './util.js';
import { lineDiff, mergeLineDiff } from './diff.js';

export async function comparePackages(A, B) {
  const aPaths = A.paths;
  const bPaths = B.paths;
  const aSet = new Set(aPaths);
  const bSet = new Set(bPaths);
  const entries = [];
  for (const p of aPaths) {
    if (!bSet.has(p)) { entries.push({ path: p, status: 'removed', text: isTextPath(p) }); continue; }
    const fa = A.fingerprint(p);
    const fb = B.fingerprint(p);
    if (fa && fb && fa === fb) continue;
    if (isTextPath(p)) {
      const [ta, tb] = await Promise.all([A.readText(p), B.readText(p)]);
      if (ta === tb) continue;
      const ld = lineDiff(ta, tb);
      entries.push({ path: p, status: 'modified', text: true, ld });
    } else {
      const [ba, bb] = await Promise.all([A.readBytes(p), B.readBytes(p)]);
      if (bytesEqual(ba, bb)) continue;
      entries.push({ path: p, status: 'modified', text: false });
    }
  }
  for (const p of bPaths) if (!aSet.has(p)) entries.push({ path: p, status: 'added', text: isTextPath(p) });
  return entries;
}

// Holds accept/reject decisions. For text modifications, per change block;
// for everything else, per file. undefined = not decided (treated as reject).
export class MergeState {
  constructor(A, B, entries) {
    this.A = A;
    this.B = B;
    this.entries = entries;
    this.byPath = new Map(entries.map((e) => [e.path, e]));
    this.decisions = new Map(); // path -> Map(blockId -> bool) | bool
  }

  units(entry) {
    return entry.status === 'modified' && entry.text ? entry.ld.changeCount : 1;
  }

  get(path, id = 0) {
    const e = this.byPath.get(path);
    const d = this.decisions.get(path);
    if (e.status === 'modified' && e.text) return d instanceof Map ? d.get(id) : undefined;
    return d;
  }

  set(path, id, value) {
    const e = this.byPath.get(path);
    if (e.status === 'modified' && e.text) {
      if (!(this.decisions.get(path) instanceof Map)) this.decisions.set(path, new Map());
      const m = this.decisions.get(path);
      if (value === undefined) m.delete(id); else m.set(id, value);
    } else if (value === undefined) this.decisions.delete(path);
    else this.decisions.set(path, value);
  }

  setFile(path, value) {
    const e = this.byPath.get(path);
    for (let i = 0; i < this.units(e); i++) this.set(path, i, value);
  }

  setAll(value) { for (const e of this.entries) this.setFile(e.path, value); }

  // { accepted, rejected, pending, total } for one entry.
  summary(entry) {
    const s = { accepted: 0, rejected: 0, pending: 0, total: this.units(entry) };
    for (let i = 0; i < s.total; i++) {
      const v = this.get(entry.path, i);
      if (v === true) s.accepted++; else if (v === false) s.rejected++; else s.pending++;
    }
    return s;
  }

  totals() {
    const t = { accepted: 0, rejected: 0, pending: 0, total: 0 };
    for (const e of this.entries) {
      const s = this.summary(e);
      t.accepted += s.accepted; t.rejected += s.rejected; t.pending += s.pending; t.total += s.total;
    }
    return t;
  }

  async build(name) {
    const out = this.A.clone(name);
    for (const e of this.entries) {
      if (e.status === 'modified' && e.text) {
        const acc = new Set();
        for (let i = 0; i < e.ld.changeCount; i++) if (this.get(e.path, i) === true) acc.add(i);
        if (acc.size) await out.setText(e.path, mergeLineDiff(e.ld, acc));
      } else if (this.get(e.path) === true) {
        if (e.status === 'removed') out.remove(e.path);
        else if (e.text) await out.setText(e.path, await this.B.readText(e.path));
        else out.setBytes(e.path, await this.B.readBytes(e.path));
      }
    }
    return out;
  }
}

// Change blocks in other text files (typically imsmanifest.xml and
// course_settings/*.xml) that mention a given path. Used to suggest
// accepting a new file together with its manifest entry.
export function relatedBlocks(state, path) {
  const needles = new Set([path, path.replace(/&/g, '&amp;')]);
  const file = path.split('/').pop();
  const id = /^(g[0-9a-f]{32})[/.]/.exec(path);
  if (id) needles.add(id[1]);
  const out = [];
  for (const e of state.entries) {
    if (e.path === path || !(e.status === 'modified' && e.text)) continue;
    for (const s of e.ld.segments) {
      if (s.type !== 'change') continue;
      const text = s.del.join('') + s.ins.join('');
      if ([...needles].some((n) => text.includes(n)) || (file.length > 6 && text.includes(file))) out.push({ path: e.path, id: s.id });
    }
  }
  return out;
}
