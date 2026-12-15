// "Compare & Merge" view.

import { h, clear, withBusy, toast, downloadBlob, dropZone } from './dom.js';
import { CanvasPackage } from '../package.js';
import { buildCourse, describePath } from '../course.js';
import { comparePackages, MergeState, relatedBlocks } from '../compare.js';
import { validateAgainstOriginal } from '../validate.js';
import { lineDiff } from '../diff.js';
import { formatBytes } from '../util.js';
import { getHtmlBody, getXmlChildText } from '../splice.js';
import { renderDiff, showValidation, confirmDialog } from './widgets.js';
import { renderPreview, blobUrlFor, mimeFor } from './content.js';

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
    this.view = 'source';
    this.renderStart();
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
    this.root.append(bar, h('div', { class: 'ws-main' }, h('aside', { class: 'sidebar' }, filter, this.list), this.pane));
    this.renderList();
    this.refreshTotals();
    if (this.state.entries.length) this.openEntry(this.state.entries[0]);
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
    if (!entries.length) this.list.append(h('p', { class: 'muted small pad' }, 'Nothing here.'));
    for (const e of entries) {
      const s = this.state.summary(e);
      const prog = s.total > 1 ? `${s.accepted}/${s.total}` : s.accepted ? '✓' : s.rejected ? '✕' : '';
      this.list.append(h('button', {
        type: 'button', class: 'ol-item cmp-item' + (this.current === e ? ' active' : '') + (s.pending === 0 ? ' decided' : ''),
        dataset: { path: e.path }, onclick: () => this.openEntry(e), title: e.path,
      }, h('span', { class: `st st-${e.status}`, title: STATUS[e.status][1] }, STATUS[e.status][0]),
      h('span', { class: 'ol-label' }, e.label, h('span', { class: 'ol-path' }, e.path)),
      h('span', { class: 'ol-prog' }, prog)));
    }
  }

  refresh() {
    this.refreshTotals();
    this.renderList();
    if (this.current) this.openEntry(this.current, true);
  }

  async openEntry(e, keepScroll = false) {
    this.current = e;
    const scroll = this.pane.scrollTop;
    for (const el of this.list.querySelectorAll('.ol-item')) el.classList.toggle('active', el.dataset.path === e.path);
    const st = this.state;
    const s = st.summary(e);
    const frag = document.createDocumentFragment();
    const decide = (v) => { st.setFile(e.path, v); this.refresh(); };
    frag.append(h('header', { class: 'item-head' },
      h('div', {}, h('span', { class: `badge st-${e.status}` }, STATUS[e.status][1])),
      h('h2', { class: 'item-title' }, e.label),
      h('div', { class: 'item-paths muted small' }, e.path),
      h('div', { class: 'item-actions' },
        h('button', { type: 'button', class: 'btn btn-sm btn-accept', 'aria-pressed': String(s.accepted === s.total), onclick: () => decide(true) },
          e.status === 'modified' && e.text && s.total > 1 ? `Accept all ${s.total} changes` : e.status === 'added' ? 'Accept: add file' : e.status === 'removed' ? 'Accept: remove file' : 'Accept change'),
        h('button', { type: 'button', class: 'btn btn-sm btn-reject', 'aria-pressed': String(s.rejected === s.total), onclick: () => decide(false) },
          e.status === 'modified' && e.text && s.total > 1 ? 'Reject all' : 'Reject'),
        h('button', { type: 'button', class: 'btn btn-sm btn-ghost', onclick: () => this.next() }, 'Next →'))));

    if (e.path === 'imsmanifest.xml' || e.path.startsWith('course_settings/')) {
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

    if (e.status === 'modified' && e.text) {
      // Rendered view: page/assignment HTML, discussion topics and quiz descriptions.
      const isHtml = /\.html?$/i.test(e.path) || /^g[0-9a-f]{32}\.xml$|assessment_meta\.xml$/.test(e.path);
      if (isHtml) {
        const seg = h('div', { class: 'seg' }, [['source', 'Source changes'], ['rendered', 'Side by side']].map(([v, l]) =>
          h('button', { type: 'button', class: 'seg-btn', 'aria-selected': String(this.view === v), onclick: () => { this.view = v; this.openEntry(e, true); } }, l)));
        body.append(seg);
      }
      if (isHtml && this.view === 'rendered') await this.renderSideBySide(e, body);
      else {
        body.append(renderDiff(e.ld, {
          decision: { get: (id) => st.get(e.path, id), set: (id, v) => st.set(e.path, id, v) },
          onDecide: () => this.refresh(),
        }));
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
    body.append(h('p', { class: 'muted small' }, 'Rendered view of both versions. Accept or reject individual changes under “Source changes”.'),
      h('div', { class: 'sbs' }, h('div', {}, h('div', { class: 'sbs-head' }, h('span', { class: 'slot-tag' }, 'A'), ' Base'), fa),
        h('div', {}, h('div', { class: 'sbs-head' }, h('span', { class: 'slot-tag' }, 'B'), ' New'), fb)));
    await Promise.all([renderPreview(fa, a, this.A, { course: this.courseA }), renderPreview(fb, b, this.B, { course: this.courseB })]);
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
    this.renderStart();
  }
}

function sameResource(a, b) {
  const id = (p) => (/^(g[0-9a-f]{32})[/.]/.exec(p) || [])[1];
  return !!id(a) && id(a) === id(b);
}
