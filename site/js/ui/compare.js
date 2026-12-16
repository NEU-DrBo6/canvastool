// "Compare & Merge" view.

import { h, clear, withBusy, toast, downloadBlob, dropZone, splitLayout } from './dom.js';
import { CanvasPackage } from '../package.js';
import { buildCourse, describePath, parseRubrics, RUBRICS } from '../course.js';
import { comparePackages, MergeState, relatedBlocks, structureChanges, isBlockwise } from '../compare.js';
import { validateAgainstOriginal } from '../validate.js';
import { lineDiff } from '../diff.js';
import { formatBytes } from '../util.js';
import { getHtmlBody, getXmlChildText } from '../splice.js';
import { renderDiff, showValidation, confirmDialog } from './widgets.js';
import { renderPreview, blobUrlFor, mimeFor } from './content.js';
import { highlightRenderedDiff, setHighlight, scrollFrameTo } from './rendered-diff.js';
import { ALT, MOD, primary, plain, altOnly, isTyping, shortcutsBlocked, shortcutHint, showShortcuts } from './shortcuts.js';

const STATUS = { added: ['A', 'Added in new version'], removed: ['D', 'Removed in new version'], modified: ['M', 'Changed'] };

export class CompareView {
  constructor(root, { openInEditor }) {
    this.root = root;
    this.openInEditor = openInEditor;
    this.A = null;
    this.B = null;
    this.state = null;
    this.current = null;
    this.filter = 'all';
    this.view = 'rendered'; // HTML files open side by side; 'source' shows the change blocks
    this.highlight = true;
    this.focusId = null;    // change block with keyboard focus (source view)
    this.sbs = null;        // side by side state: { changes, docA, docB, index, label }
    this.structure = [];    // module and item changes, see structureChanges()
    this.inStructure = false;
    this.renderStart();
    document.addEventListener('keydown', (e) => this.onKey(e));
  }

  hasUnsavedChanges() { return !!(this.state && this.state.totals().accepted); }

  renderStart() {
    clear(this.root);
    const slot = (which, title, hint) => {
      const pkg = this[which];
      const box = h('div', { class: 'slot' });
      box.append(h('div', { class: 'slot-head' }, h('span', { class: 'slot-tag' }, which), ' ', title));
      if (pkg) {
        box.append(h('div', { class: 'slot-file' }, h('strong', {}, pkg.name), ' ', h('span', { class: 'muted' }, formatBytes(pkg.bytes.length))),
          h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { this[which] = null; this.renderStart(); } }, 'Change'));
      } else {
        box.append(dropZone({ title: `Open version ${which}`, hint, onFile: (f) => this.loadSlot(which, f) }));
      }
      return box;
    };
    const ready = this.A && this.B;
    this.root.append(h('div', { class: 'start start-compare' },
      h('div', { class: 'start-text' },
        h('h1', {}, 'Compare two versions of a course'),
        h('p', {}, 'Open two exports of the same course. You will see every difference, file by file and paragraph by paragraph, and decide which changes from version B to take. The result is version A with the changes you accepted.'),
        h('p', {}, 'Comparing only carries over changes that were already made in Canvas. It cannot add, remove or move content itself, so make structural changes in Canvas and export again.'),
        h('p', { class: 'muted small' }, 'Undecided changes are left out, so nothing reaches the result unless you accept it.')),
      h('div', { class: 'slots' },
        slot('A', 'Base version', 'The version to start from, e.g. the course as it is now.'),
        slot('B', 'New version', 'The version with changes to review, e.g. one a colleague edited.')),
      h('div', { class: 'start-actions' },
        h('button', { type: 'button', class: 'btn btn-primary btn-lg', disabled: !ready, onclick: () => this.compare() }, 'Compare'))));
  }

  async loadSlot(which, file) {
    try {
      this[which] = await withBusy(`Opening ${file.name}…`, () => CanvasPackage.load(file, file.name));
      this.renderStart();
    } catch (e) {
      console.error(e);
      toast(e.message || String(e), 'error');
    }
  }

  async compare() {
    try {
      await withBusy('Comparing…', async () => {
        const entries = await comparePackages(this.A, this.B);
        this.state = new MergeState(this.A, this.B, entries);
        [this.courseA, this.courseB] = await Promise.all([buildCourse(this.A), buildCourse(this.B)]);
        const label = (e) => describePath(e.status === 'added' ? this.courseB : this.courseA, e.path);
        const rank = (p) => (p === 'imsmanifest.xml' ? 2 : p.startsWith('course_settings/') ? 1 : 0);
        for (const e of entries) e.label = label(e);
        entries.sort((x, y) => rank(x.path) - rank(y.path) || x.label.localeCompare(y.label) || x.path.localeCompare(y.path));
        // Module and item changes, in plain words, tied to their blocks in the structure files.
        this.structure = structureChanges(this.courseA, this.courseB, entries);
        for (const c of this.structure) {
          for (const b of c.blocks) {
            const e = this.state.byPath.get(b.path);
            if (!e.notes) e.notes = new Map();
            if (!e.notes.has(b.id)) e.notes.set(b.id, []);
            e.notes.get(b.id).push(c.text);
          }
        }
      });
      this.renderWorkspace();
    } catch (e) {
      console.error(e);
      toast(e.message || String(e), 'error');
    }
  }

  renderWorkspace() {
    clear(this.root);
    this.totalsEl = h('div', { class: 'totals' });
    const bar = h('div', { class: 'ws-bar' },
      h('div', { class: 'ws-title' },
        h('div', { class: 'ws-course' }, this.courseA.title),
        h('div', { class: 'ws-file muted' }, h('span', { class: 'slot-tag' }, 'A'), ` ${this.A.name}  `, h('span', { class: 'slot-tag' }, 'B'), ` ${this.B.name}`)),
      this.totalsEl,
      h('button', { type: 'button', class: 'btn', onclick: () => { this.state.setAll(true); this.refresh(); } }, 'Accept all'),
      h('button', { type: 'button', class: 'btn', onclick: () => { this.state.setAll(false); this.refresh(); } }, 'Reject all'),
      h('button', { type: 'button', class: 'btn', onclick: () => this.check() }, 'Check result'),
      h('button', { type: 'button', class: 'btn', onclick: () => this.toEditor() }, 'Open result in editor'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => this.download() }, 'Download result'),
      h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => this.startOver() }, 'Start over'));

    const filter = h('select', { class: 'input', 'aria-label': 'Show' },
      [['all', 'All differences'], ['pending', 'Not decided'], ['accepted', 'Accepted'], ['rejected', 'Rejected']].map(([v, l]) => h('option', { value: v, selected: this.filter === v }, l)));
    filter.addEventListener('change', () => { this.filter = filter.value; this.renderList(); });
    this.list = h('nav', { class: 'outline' });
    this.pane = h('section', { class: 'pane' });
    const hint = shortcutHint([
      [[['A'], ['R']], 'accept / reject'],
      [[['J'], ['K']], 'next / previous change'],
    ], () => this.showShortcuts());
    this.root.append(bar, splitLayout(h('aside', { class: 'sidebar' }, filter, this.list, hint), this.pane));
    this.renderList();
    this.refreshTotals();
    if (this.structure.length) this.openStructure();
    else if (this.state.entries.length) this.openEntry(this.state.entries[0]);
    else this.pane.append(h('div', { class: 'empty' }, h('h2', {}, 'The two packages are identical'), h('p', { class: 'muted' }, 'There is nothing to merge.')));
  }

  refreshTotals() {
    const t = this.state.totals();
    clear(this.totalsEl).append(
      h('span', { class: 'tot tot-acc' }, `${t.accepted} accepted`),
      h('span', { class: 'tot tot-rej' }, `${t.rejected} rejected`),
      h('span', { class: 'tot tot-pen' }, `${t.pending} undecided`));
  }

  renderList() {
    clear(this.list);
    const entries = this.state.entries.filter((e) => {
      if (this.filter === 'all') return true;
      const s = this.state.summary(e);
      return s[this.filter] > 0;
    });
    if (this.structure.length) {
      const sum = this.structureSummary();
      this.list.append(h('button', {
        type: 'button', class: 'ol-item cmp-item cmp-structure' + (this.inStructure ? ' active' : '') + (sum.pending === 0 ? ' decided' : ''),
        onclick: () => this.openStructure(),
      }, h('span', { class: 'st st-structure', title: 'Modules and module items' }, '≡'),
      h('span', { class: 'ol-label' }, 'Course structure', h('span', { class: 'ol-path' }, `${this.structure.length} module or item change${this.structure.length === 1 ? '' : 's'}`)),
      h('span', { class: 'ol-prog' }, sum.total ? `${sum.accepted}/${sum.total}` : '')));
    }
    if (!entries.length) this.list.append(h('p', { class: 'muted small pad' }, 'Nothing here.'));
    for (const e of entries) {
      const s = this.state.summary(e);
      const prog = s.total > 1 ? `${s.accepted}/${s.total}` : s.accepted ? '✓' : s.rejected ? '✕' : '';
      this.list.append(h('button', {
        type: 'button', class: 'ol-item cmp-item' + (this.current === e ? ' active' : '') + (s.pending === 0 ? ' decided' : ''),
        dataset: { path: e.path }, onclick: () => this.openEntry(e), title: e.path,
      }, h('span', { class: `st st-${e.status}`, title: STATUS[e.status][1] }, STATUS[e.status][0]),
      h('span', { class: 'ol-label' }, e.label, h('span', { class: 'ol-path' }, e.notes ? `${e.path} · ${e.notes.size} structure change${e.notes.size === 1 ? '' : 's'}` : e.whole ? `${e.path} · whole file` : e.path)),
      h('span', { class: 'ol-prog' }, prog)));
    }
  }

  refresh() {
    this.refreshTotals();
    this.renderList();
    if (this.inStructure) this.openStructure(true);
    else if (this.current) this.openEntry(this.current, true);
  }

  // Decision state of a structure change, from its blocks.
  structureState(c) {
    const vals = c.blocks.map((b) => this.state.get(b.path, b.id));
    if (!vals.length) return 'info';
    if (vals.every((v) => v === true)) return 'accepted';
    if (vals.every((v) => v === false)) return 'rejected';
    return vals.some((v) => v !== undefined) ? 'mixed' : 'pending';
  }

  structureSummary() {
    const s = { accepted: 0, pending: 0, total: 0 };
    for (const c of this.structure) {
      const st = this.structureState(c);
      if (st === 'info') continue;
      s.total++;
      if (st === 'accepted') s.accepted++;
      if (st === 'pending' || st === 'mixed') s.pending++;
    }
    return s;
  }

  // Overview of module and item changes, with accept / reject for each.
  openStructure(keepScroll = false) {
    this.inStructure = true;
    this.current = null;
    this.sbs = null;
    const scroll = this.pane.scrollTop;
    for (const el of this.list.querySelectorAll('.ol-item')) el.classList.toggle('active', el.classList.contains('cmp-structure'));
    const decide = (c, v) => { for (const b of c.blocks) this.state.set(b.path, b.id, v); this.refresh(); };
    const label = { accepted: 'Accepted', rejected: 'Rejected', mixed: 'Partly accepted', pending: 'Not decided', info: 'Shown in the files below' };
    const rows = this.structure.map((c) => {
      const st = this.structureState(c);
      const where = [...new Set(c.blocks.map((b) => b.path))];
      return h('div', { class: 'struct-row st-' + st },
        h('div', { class: 'struct-text' }, c.text,
          h('div', { class: 'muted small' }, label[st], where.length ? ' · in ' : '', where.map((p, i) => [i ? ', ' : '', h('a', {
            href: '#', onclick: (ev) => { ev.preventDefault(); this.showBlock(p, c.blocks.find((b) => b.path === p).id); },
          }, p)]))),
        c.blocks.length ? h('div', { class: 'struct-actions' },
          h('button', { type: 'button', class: 'btn btn-sm btn-accept', 'aria-pressed': String(st === 'accepted'), onclick: () => decide(c, st === 'accepted' ? undefined : true) }, 'Accept'),
          h('button', { type: 'button', class: 'btn btn-sm btn-reject', 'aria-pressed': String(st === 'rejected'), onclick: () => decide(c, st === 'rejected' ? undefined : false) }, 'Reject')) : null);
    });
    clear(this.pane).append(
      h('header', { class: 'item-head' },
        h('div', {}, h('span', { class: 'badge st-modified' }, 'Modules')),
        h('h2', { class: 'item-title' }, 'Course structure'),
        h('p', { class: 'muted' }, 'Module names, module items and their order are stored in imsmanifest.xml and course_settings/module_meta.xml. This list says what changed in plain words. Accepting a line accepts its changes in both files.')),
      h('div', { class: 'struct-list' }, rows));
    this.pane.scrollTop = keepScroll ? scroll : 0;
  }

  showBlock(path, id) {
    const e = this.state.byPath.get(path);
    if (e) this.openEntry(e, false, id);
  }

  // focusId: change block to focus and scroll to (source view).
  async openEntry(e, keepScroll = false, focusId = null) {
    this.inStructure = false;
    const sameFile = this.current === e;
    this.current = e;
    this.sbs = null;
    if (!sameFile && focusId === null) this.focusId = null;
    const scroll = this.pane.scrollTop;
    for (const el of this.list.querySelectorAll('.ol-item')) el.classList.toggle('active', el.dataset.path === e.path);
    const st = this.state;
    const s = st.summary(e);
    const frag = document.createDocumentFragment();
    const decide = (v) => this.decideFile(e, v);
    frag.append(h('header', { class: 'item-head' },
      h('div', {}, h('span', { class: `badge st-${e.status}` }, STATUS[e.status][1])),
      h('h2', { class: 'item-title' }, e.label),
      h('div', { class: 'item-paths muted small' }, e.path),
      h('div', { class: 'item-actions' },
        h('button', { type: 'button', class: 'btn btn-sm btn-accept', 'aria-pressed': String(s.accepted === s.total), onclick: () => decide(true) },
          isBlockwise(e) && s.total > 1 ? `Accept all ${s.total} changes` : e.whole ? 'Accept whole file' : e.status === 'added' ? 'Accept: add file' : e.status === 'removed' ? 'Accept: remove file' : 'Accept change'),
        h('button', { type: 'button', class: 'btn btn-sm btn-reject', 'aria-pressed': String(s.rejected === s.total), onclick: () => decide(false) },
          isBlockwise(e) && s.total > 1 ? 'Reject all' : e.whole ? 'Reject whole file' : 'Reject'),
        h('button', { type: 'button', class: 'btn btn-sm btn-ghost', onclick: () => this.next() }, 'Next →'))));

    if (e.whole) {
      frag.append(h('p', { class: 'note' }, `This file is accepted or rejected as a whole: ${e.ld.changeCount} change${e.ld.changeCount === 1 ? '' : 's'}, shown below for reading. `
        + 'CanvasTool does not edit rubrics, quiz questions or course settings, and taking only some lines of this file could leave mismatched IDs or points.'));
      if (e.path === RUBRICS) {
        const slot = h('div', {});
        frag.append(slot);
        this.rubricSummary().then((el) => slot.replaceWith(el), () => slot.remove());
      }
    } else if (e.path === 'imsmanifest.xml' || e.path.startsWith('course_settings/')) {
      frag.append(h('p', { class: 'note' }, 'This file describes the course structure. When you accept a new page, assignment or file, also accept the matching change here, otherwise Canvas will not know about it. The check before download warns about mismatches.'));
    }
    if (e.status !== 'modified') {
      const rel = relatedBlocks(st, e.path);
      const relFiles = st.entries.filter((x) => x !== e && x.status === e.status && sameResource(x.path, e.path));
      if (rel.length || relFiles.length) {
        const all = () => {
          st.setFile(e.path, true);
          for (const r of rel) st.set(r.path, r.id, true);
          for (const f of relFiles) st.setFile(f.path, true);
          this.refresh();
        };
        frag.append(h('div', { class: 'note note-rel' },
          h('div', {}, `Related changes: ${rel.length} change block(s) in ${[...new Set(rel.map((r) => r.path))].join(', ') || 'no structure files'}`,
            relFiles.length ? `, and ${relFiles.length} other file(s) of the same item` : '', '.'),
          h('button', { type: 'button', class: 'btn btn-sm btn-accept', onclick: all }, 'Accept this file with its related changes')));
      }
    }

    const body = h('div', {});
    frag.append(body);
    clear(this.pane).append(frag);
    if (keepScroll) this.pane.scrollTop = scroll; else this.pane.scrollTop = 0;

    if (e.whole) {
      body.append(renderDiff(e.ld));
    } else if (e.status === 'modified' && e.text) {
      // Rendered view: page/assignment HTML, discussion topics and quiz descriptions.
      const isHtml = /\.html?$/i.test(e.path) || /^g[0-9a-f]{32}\.xml$|assessment_meta\.xml$/.test(e.path);
      if (isHtml) {
        const seg = h('div', { class: 'seg' }, [['source', 'Source changes'], ['rendered', 'Side by side']].map(([v, l]) =>
          h('button', { type: 'button', class: 'seg-btn', 'aria-selected': String(this.view === v), onclick: () => { this.view = v; this.openEntry(e, true); } }, l)));
        body.append(seg);
      }
      if (isHtml && this.view === 'rendered') await this.renderSideBySide(e, body);
      else {
        const diff = renderDiff(e.ld, {
          decision: { get: (id) => st.get(e.path, id), set: (id, v) => st.set(e.path, id, v) },
          onDecide: (id, v) => this.afterDecide(e, id, v),
          notes: e.notes,
        });
        diff.addEventListener('click', (ev) => {
          const b = ev.target.closest('.dchange');
          if (b) this.focusChange(Number(b.dataset.id), false);
        });
        body.append(diff);
        if (this.current !== e) return;
        const first = focusId !== null ? focusId : this.focusId !== null ? this.focusId : this.firstPending(e);
        this.focusChange(first, focusId !== null);
      }
    } else if (e.text) {
      const pkg = e.status === 'added' ? this.B : this.A;
      const text = await pkg.readText(e.path);
      const ld = e.status === 'added' ? lineDiff('', text) : lineDiff(text, '');
      body.append(renderDiff(ld));
    } else {
      await this.renderBinary(e, body);
    }
  }

  async renderSideBySide(e, body) {
    const extract = async (pkg) => {
      const t = await pkg.readText(e.path);
      if (/\.html?$/i.test(e.path)) return getHtmlBody(t);
      for (const tag of ['text', 'description']) {
        try { const v = getXmlChildText(t, tag); if (v !== null) return v; } catch { /* ignore */ }
      }
      return null;
    };
    const [a, b] = await Promise.all([extract(this.A), extract(this.B)]);
    if (a === null || b === null) { body.append(h('p', { class: 'muted' }, 'No rendered view for this file.')); return; }
    const fa = h('iframe', { class: 'preview-frame', title: 'Version A' });
    const fb = h('iframe', { class: 'preview-frame', title: 'Version B' });
    body.append(h('p', { class: 'muted small' }, 'Rendered view of both versions. To accept or reject single changes, switch to “Source changes” (V).'),
      h('div', { class: 'sbs' }, h('div', {}, h('div', { class: 'sbs-head' }, h('span', { class: 'slot-tag' }, 'A'), ' Base'), fa),
        h('div', {}, h('div', { class: 'sbs-head' }, h('span', { class: 'slot-tag' }, 'B'), ' New'), fb)));
    await Promise.all([renderPreview(fa, a, this.A, { course: this.courseA }), renderPreview(fb, b, this.B, { course: this.courseB })]);
    if (this.current !== e || !fa.contentDocument || !fb.contentDocument) return;

    const changes = highlightRenderedDiff(fa.contentDocument, fb.contentDocument);
    const sbs = { changes, docA: fa.contentDocument, docB: fb.contentDocument, index: -1 };
    this.sbs = sbs;
    for (const d of [sbs.docA, sbs.docB]) {
      setHighlight(d, this.highlight);
      d.addEventListener('keydown', (ev) => this.onKey(ev));
    }
    const toggle = h('input', { type: 'checkbox', checked: this.highlight });
    toggle.addEventListener('change', () => this.setHighlight(toggle.checked));
    sbs.toggle = toggle;
    sbs.label = h('span', { class: 'sbs-count' });
    const nav = (d) => h('button', { type: 'button', class: 'btn btn-sm', disabled: !changes.length, onclick: () => this.sbsStep(d) }, d > 0 ? 'Next change ↓' : '↑ Previous');
    body.querySelector('.sbs').before(h('div', { class: 'sbs-bar' },
      h('label', { class: 'sbs-toggle' }, toggle, ' Highlight changes'),
      h('span', { class: 'sbs-legend' }, h('span', { class: 'lg lg-del' }, 'Removed'), h('span', { class: 'lg lg-ins' }, 'Added'), h('span', { class: 'lg lg-chg' }, 'Changed')),
      sbs.label, nav(-1), nav(1)));
    this.sbsLabel();
  }

  sbsLabel() {
    const s = this.sbs;
    if (!s) return;
    const n = s.changes.length;
    s.label.textContent = !n ? 'No visible differences' : s.index < 0 ? `${n} change${n === 1 ? '' : 's'}` : `Change ${s.index + 1} of ${n}`;
  }

  setHighlight(on) {
    this.highlight = on;
    if (!this.sbs) return;
    this.sbs.toggle.checked = on;
    setHighlight(this.sbs.docA, on);
    setHighlight(this.sbs.docB, on);
  }

  // Moves to the next/previous highlighted change in the side by side view.
  // Returns false at either end.
  sbsStep(dir) {
    const s = this.sbs;
    if (!s || !s.changes.length) return false;
    const i = s.index + dir;
    if (i < 0 || i >= s.changes.length) return false;
    s.index = i;
    const c = s.changes[i];
    for (const el of [...s.docA.querySelectorAll('.cc-focus'), ...s.docB.querySelectorAll('.cc-focus')]) el.classList.remove('cc-focus');
    for (const el of [...c.a, ...c.b]) el.classList.add('cc-focus');
    if (!this.highlight) this.setHighlight(true);
    scrollFrameTo(s.docA, c.a[0] || c.anchorA);
    scrollFrameTo(s.docB, c.b[0] || c.anchorB);
    this.sbsLabel();
    return true;
  }

  // Which rubrics differ between A and B, in plain words.
  async rubricSummary() {
    const read = async (pkg) => (pkg.has(RUBRICS) ? parseRubrics(await pkg.readText(RUBRICS)) : new Map());
    const [a, b] = await Promise.all([read(this.A), read(this.B)]);
    const lines = [];
    for (const [id, rb] of b) {
      const ra = a.get(id);
      if (!ra) lines.push(`Added: “${rb.title}”`);
      else if (JSON.stringify(ra) !== JSON.stringify(rb)) lines.push(ra.title === rb.title ? `Changed: “${rb.title}”` : `Changed: “${ra.title}” → “${rb.title}”`);
    }
    for (const [id, ra] of a) if (!b.has(id)) lines.push(`Removed: “${ra.title}”`);
    if (!lines.length) return h('p', { class: 'muted small' }, 'The rubrics read the same in both versions; only formatting or metadata differs.');
    return h('div', { class: 'rubric-changes' }, h('strong', {}, 'Rubrics in version B'), h('ul', {}, lines.map((l) => h('li', {}, l))));
  }

  // --- change blocks (source view) ---

  firstPending(e) {
    if (!e.ld) return null;
    for (let id = 0; id < e.ld.changeCount; id++) if (this.state.get(e.path, id) === undefined) return id;
    return e.ld.changeCount ? 0 : null;
  }

  focusChange(id, scroll) {
    this.focusId = id;
    for (const b of this.pane.querySelectorAll('.dchange')) b.classList.toggle('dchange-focus', Number(b.dataset.id) === id);
    const el = id !== null && this.pane.querySelector(`.dchange[data-id="${id}"]`);
    if (el && scroll) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  sourceBlocks() {
    const e = this.current;
    return !this.sbs && e && isBlockwise(e) && this.pane.querySelector('.dchange') ? e : null;
  }

  // After an accept or reject: go to the next undecided change in this file,
  // or else the next file that still has one.
  afterDecide(e, id, value) {
    this.refreshTotals();
    this.renderList();
    if (value === undefined) { this.openEntry(e, true, id); return; }
    const n = e.ld ? e.ld.changeCount : 0;
    for (let k = 1; k < n; k++) {
      const next = (id + k) % n;
      if (this.state.get(e.path, next) === undefined) { this.openEntry(e, true, next); return; }
    }
    this.advanceFile(e, id);
  }

  decideFile(e, value) {
    this.state.setFile(e.path, value);
    this.refreshTotals();
    this.renderList();
    this.advanceFile(e, null);
  }

  advanceFile(e, focusId) {
    const nxt = this.nextPendingEntry();
    if (nxt) { this.openEntry(nxt); return; }
    this.openEntry(e, true, focusId);
    toast('Every change has a decision. Download the result when you are ready.', 'ok');
  }

  nextPendingEntry() {
    const list = this.state.entries;
    const i = list.indexOf(this.current);
    return list.slice(i + 1).concat(list.slice(0, i + 1)).find((x) => this.state.summary(x).pending > 0) || null;
  }

  // Entries in the order the sidebar shows them (respects the filter).
  visibleEntries() {
    const paths = [...this.list.querySelectorAll('.ol-item')].map((b) => b.dataset.path);
    return paths.map((p) => this.state.entries.find((x) => x.path === p)).filter(Boolean);
  }

  stepFile(dir, { toEnd = false } = {}) {
    const list = this.visibleEntries();
    if (!list.length) return;
    const i = list.indexOf(this.current);
    const n = list[i < 0 ? 0 : (i + dir + list.length) % list.length];
    this.openEntry(n).then(() => {
      if (!toEnd) return;
      if (this.sbs) { this.sbs.index = this.sbs.changes.length; this.sbsStep(-1); }
      else if (this.sourceBlocks()) this.focusChange(n.ld.changeCount - 1, true);
    });
  }

  // J / K: next or previous change, continuing into the next or previous file.
  stepChange(dir) {
    if (this.sbs) {
      if (!this.sbsStep(dir)) this.stepFile(dir, { toEnd: dir < 0 });
      return;
    }
    const e = this.sourceBlocks();
    if (e) {
      const id = (this.focusId === null ? (dir > 0 ? -1 : e.ld.changeCount) : this.focusId) + dir;
      if (id >= 0 && id < e.ld.changeCount) { this.focusChange(id, true); return; }
    }
    this.stepFile(dir, { toEnd: dir < 0 });
  }

  // A / R / U: decide the focused change block, or the whole file when there are no blocks on screen.
  decideKey(value) {
    const e = this.sourceBlocks();
    if (e && this.focusId !== null) {
      const id = this.focusId;
      this.state.set(e.path, id, value);
      this.afterDecide(e, id, value);
    } else if (this.current) {
      if (value === undefined) { this.state.setFile(this.current.path, undefined); this.refresh(); }
      else this.decideFile(this.current, value);
    }
  }

  toggleView() {
    const seg = this.pane.querySelector('.seg');
    if (!seg || !this.current) return;
    this.view = this.view === 'rendered' ? 'source' : 'rendered';
    this.openEntry(this.current, false, this.view === 'source' ? this.firstPending(this.current) : null);
  }

  shortcutGroups() {
    return [
      ['Deciding', [
        [[['A']], 'Accept the focused change (in side by side: the whole file)'],
        [[['R']], 'Reject the focused change (in side by side: the whole file)'],
        [[['U']], 'Clear the decision'],
        [[], 'After a decision, the next undecided change opens by itself.'],
      ]],
      ['Moving around', [
        [[['J'], ['↓']], 'Next change'],
        [[['K'], ['↑']], 'Previous change'],
        [[['N']], 'Next file with undecided changes'],
        [[[ALT, '↓'], [ALT, '↑']], 'Next / previous file'],
      ]],
      ['View', [
        [[['V']], 'Switch between side by side and source changes'],
        [[['H']], 'Turn highlighting on or off (side by side)'],
        [[[MOD, 'S']], 'Check and download the result'],
        [[['?']], 'Show this list'],
      ]],
    ];
  }

  showShortcuts() { showShortcuts(this.shortcutGroups()); }

  onKey(e) {
    if (!this.state || !this.list || !this.list.isConnected || shortcutsBlocked(this.root) || e.defaultPrevented) return;
    const k = e.key;
    if (primary(e) && k.toLowerCase() === 's') { e.preventDefault(); this.download(); return; }
    if (altOnly(e) && (k === 'ArrowDown' || k === 'ArrowUp')) { e.preventDefault(); this.stepFile(k === 'ArrowDown' ? 1 : -1); return; }
    if (isTyping(e) && e.target.ownerDocument === document) return;
    if (k === '?' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); this.showShortcuts(); return; }
    if (!plain(e)) return;
    const act = {
      a: () => this.decideKey(true), r: () => this.decideKey(false), u: () => this.decideKey(undefined),
      j: () => this.stepChange(1), k: () => this.stepChange(-1), arrowdown: () => this.stepChange(1), arrowup: () => this.stepChange(-1),
      n: () => this.next(), v: () => this.toggleView(), h: () => this.sbs && this.setHighlight(!this.highlight),
    }[k.toLowerCase()];
    // Plain arrows only move between changes when they would not scroll something else.
    if (act && (k.startsWith('Arrow') ? e.target === document.body || e.target.closest?.('.cmp-item, .dchange-bar') : true)) { e.preventDefault(); act(); }
  }

  async renderBinary(e, body) {
    const mime = mimeFor(e.path);
    const cell = async (pkg, tag) => {
      if (!pkg.has(e.path)) return h('div', { class: 'muted' }, h('span', { class: 'slot-tag' }, tag), ' (not present)');
      const url = await blobUrlFor(pkg, e.path);
      return h('div', {}, h('div', { class: 'sbs-head' }, h('span', { class: 'slot-tag' }, tag), ` ${formatBytes(pkg.size(e.path))}`),
        mime.startsWith('image/') ? h('img', { src: url, class: 'file-img', alt: tag }) : h('a', { href: url, download: e.path.split('/').pop(), class: 'btn btn-sm' }, 'Download'));
    };
    body.append(h('div', { class: 'sbs' }, await cell(this.A, 'A'), await cell(this.B, 'B')));
  }

  next() {
    const list = this.state.entries;
    const i = list.indexOf(this.current);
    const after = list.slice(i + 1).concat(list.slice(0, i + 1));
    const n = after.find((e) => this.state.summary(e).pending > 0) || list[(i + 1) % list.length];
    if (n) this.openEntry(n);
  }

  async buildResult() {
    const base = this.A.name.replace(/\.(imscc|zip)$/i, '');
    return withBusy('Merging…', () => this.state.build(`${base}-merged.imscc`));
  }

  async check() {
    const pkg = await this.buildResult();
    const result = await withBusy('Checking result…', () => validateAgainstOriginal(pkg));
    await showValidation(result, { title: 'Merged package check', allowAction: false });
  }

  async download() {
    const t = this.state.totals();
    if (t.pending && !(await confirmDialog('Some changes are undecided', `${t.pending} change(s) are not decided yet. They will be left out (version A is kept). Continue?`, 'Continue'))) return;
    const pkg = await this.buildResult();
    const result = await withBusy('Checking result…', () => validateAgainstOriginal(pkg));
    if (!(await showValidation(result, { title: 'Merged package check', actionLabel: 'Download result' }))) return;
    const blob = await withBusy('Building package…', (p) => pkg.generate({ type: 'blob', onProgress: p }));
    downloadBlob(blob, pkg.name);
    toast('Merged package downloaded.', 'ok');
  }

  async toEditor() {
    const pkg = await this.buildResult();
    this.openInEditor(pkg);
  }

  async startOver() {
    if (this.hasUnsavedChanges() && !(await confirmDialog('Start over?', 'Your accept/reject decisions will be lost.', 'Start over'))) return;
    this.state = null;
    this.current = null;
    this.structure = [];
    this.inStructure = false;
    this.renderStart();
  }
}

function sameResource(a, b) {
  const id = (p) => (/^(g[0-9a-f]{32})[/.]/.exec(p) || [])[1];
  return !!id(a) && id(a) === id(b);
}
