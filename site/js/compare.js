// Compares two packages (A = base, B = other version) file by file, and
// builds a merged package: A plus the changes from B that were accepted.

import { isTextPath, bytesEqual } from './util.js';
import { lineDiff, mergeLineDiff } from './diff.js';

// Files that are accepted or rejected as a whole, never per change block:
// structured data that CanvasTool shows read-only (rubrics, quiz questions,
// course settings). Taking only some lines of these could leave
// mismatched IDs, points or settings behind. imsmanifest.xml and
// module_meta.xml stay per block: "Course structure" ties their blocks together.
export function isWholeFile(path) {
  if (path === 'course_settings/module_meta.xml') return false;
  return /^course_settings\/[^/]+\.xml$/.test(path) || /(^|\/)assessment_qti\.xml$/.test(path) || /\.qti$/i.test(path);
}

// Modified text files that are decided per change block.
export function isBlockwise(e) {
  return e.status === 'modified' && e.text && !e.whole;
}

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
      entries.push({ path: p, status: 'modified', text: true, ld, whole: isWholeFile(p) });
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
// for whole files (isWholeFile) and everything else, per file. undefined = not decided (treated as reject).
export class MergeState {
  constructor(A, B, entries) {
    this.A = A;
    this.B = B;
    this.entries = entries;
    this.byPath = new Map(entries.map((e) => [e.path, e]));
    this.decisions = new Map(); // path -> Map(blockId -> bool) | bool
  }

  units(entry) {
    return isBlockwise(entry) ? entry.ld.changeCount : 1;
  }

  get(path, id = 0) {
    const e = this.byPath.get(path);
    const d = this.decisions.get(path);
    if (isBlockwise(e)) return d instanceof Map ? d.get(id) : undefined;
    return d;
  }

  set(path, id, value) {
    const e = this.byPath.get(path);
    if (isBlockwise(e)) {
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
      if (isBlockwise(e)) {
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
// accepting a new file together with its manifest entry. A whole file
// counts as one block (id 0), so accepting it takes the whole file.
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
      if ([...needles].some((n) => text.includes(n)) || (file.length > 6 && text.includes(file))) {
        out.push({ path: e.path, id: e.whole ? 0 : s.id });
        if (e.whole) break;
      }
    }
  }
  return out;
}

// Course structure differences (modules and module items) between two
// courses, in plain words, each tied to the change blocks in
// imsmanifest.xml / course_settings/*.xml that carry it.
// Returns [{ kind, text, blocks: [{ path, id }] }]. A change whose blocks
// cannot be identified gets blocks: [] (shown for information only).
export function structureChanges(courseA, courseB, entries) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const files = entries.filter((e) => isBlockwise(e) && (e.path === 'imsmanifest.xml' || e.path.startsWith('course_settings/')));
  const segs = [];
  for (const e of files) for (const s of e.ld.segments) if (s.type === 'change') segs.push({ path: e.path, id: s.id, del: s.del.join(''), ins: s.ins.join('') });
  const find = (pred) => segs.filter(pred).map(({ path, id }) => ({ path, id }));
  const renamed = (a, b) => find((s) => s.del.includes(`>${esc(a)}<`) && s.ins.includes(`>${esc(b)}<`));
  const mentions = (id, side) => find((s) => s[side].includes(`"${id}"`));

  const flatten = (course) => {
    const mods = new Map(), items = new Map();
    const walk = (nodes, mod) => { for (const n of nodes) { if (n.id) items.set(n.id, { node: n, mod }); walk(n.children, mod); } };
    for (const m of course.modules) { if (m.id) mods.set(m.id, m); walk(m.children, m); }
    return { mods, items };
  };
  const A = flatten(courseA), B = flatten(courseB);
  const name = (n) => `“${n.title || 'Untitled'}”`;
  const out = [];

  for (const [id, mb] of B.mods) {
    const ma = A.mods.get(id);
    if (!ma) out.push({ kind: 'module-added', text: `Module added: ${name(mb)}`, blocks: mentions(id, 'ins') });
    else if (ma.title !== mb.title) out.push({ kind: 'module-renamed', text: `Module renamed: ${name(ma)} → ${name(mb)}`, blocks: renamed(ma.title, mb.title) });
  }
  for (const [id, ma] of A.mods) if (!B.mods.has(id)) out.push({ kind: 'module-removed', text: `Module removed: ${name(ma)}`, blocks: mentions(id, 'del') });

  const orderA = [...A.mods.keys()].filter((id) => B.mods.has(id));
  const orderB = [...B.mods.keys()].filter((id) => A.mods.has(id));
  if (orderA.join() !== orderB.join()) out.push({ kind: 'module-order', text: 'Module order changed', blocks: [] });

  for (const [id, ib] of B.items) {
    const ia = A.items.get(id);
    if (!ia) { out.push({ kind: 'item-added', text: `Item added to ${name(ib.mod)}: ${name(ib.node)}`, blocks: mentions(id, 'ins') }); continue; }
    if (ia.mod.id !== ib.mod.id) out.push({ kind: 'item-moved', text: `Item ${name(ib.node)} moved from ${name(ia.mod)} to ${name(ib.mod)}`, blocks: [...mentions(id, 'del'), ...mentions(id, 'ins')] });
    if (ia.node.title !== ib.node.title) out.push({ kind: 'item-renamed', text: `Module item renamed in ${name(ib.mod)}: ${name(ia.node)} → ${name(ib.node)}`, blocks: renamed(ia.node.title, ib.node.title) });
  }
  for (const [id, ia] of A.items) if (!B.items.has(id)) out.push({ kind: 'item-removed', text: `Item removed from ${name(ia.mod)}: ${name(ia.node)}`, blocks: mentions(id, 'del') });

  for (const c of out) {
    const seen = new Set();
    c.blocks = c.blocks.filter((b) => { const k = b.path + '#' + b.id; if (seen.has(k)) return false; seen.add(k); return true; });
  }
  return out;
}
