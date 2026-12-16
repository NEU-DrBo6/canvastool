// "Review & Edit" view.

import { h, clear, debounce, withBusy, toast, downloadBlob, dropZone, splitLayout } from './dom.js';
import { CanvasPackage } from '../package.js';
import { buildCourse, KIND_LABELS, KIND_ORDER, describePath } from '../course.js';
import { validateAgainstOriginal } from '../validate.js';
import { lineDiff } from '../diff.js';
import { formatBytes, isTextPath, parseXml, descendantsByName } from '../util.js';
import { VisualEditor } from './richtext.js';
import { renderPreview, blobUrlFor, mimeFor } from './content.js';
import { renderDiff, showValidation, pickLink, confirmDialog } from './widgets.js';

export class EditorView {
  constructor(root) {
    this.root = root;
    this.pkg = null;
    this.course = null;
    this.current = null;
    this.outlineMode = 'modules';
    this.bodyTab = 'visual';
    this.pending = null; // pending debounced commit
    this.renderStart();
  }

  hasUnsavedChanges() { return !!(this.pkg && this.pkg.changedPaths().length); }

  renderStart() {
    clear(this.root);
    this.root.append(h('div', { class: 'start' },
      h('div', { class: 'start-text' },
        h('h1', {}, 'Review and edit a Canvas export'),
        h('p', {}, 'Open a course export (.imscc) to browse its pages, assignments, discussions and quizzes, fix typos or links, then download a package you can import back into Canvas.'),
        h('ul', { class: 'bullets' },
          h('li', {}, 'Everything happens in your browser. The file is never uploaded anywhere.'),
          h('li', {}, 'Only the files you edit change. Every other file in the package is written back byte-for-byte.'),
          h('li', {}, 'Before downloading, the package is checked so your edits cannot break the import.'))),
      dropZone({ title: 'Open a Canvas export', onFile: (f) => this.loadFile(f) })));
  }

  async loadFile(file) {
    try {
      const pkg = await withBusy('Opening package…', () => CanvasPackage.load(file, file.name));
      await this.open(pkg);
    } catch (e) {
      console.error(e);
      toast(e.message || String(e), 'error');
    }
  }

  async open(pkg) {
    if (this.hasUnsavedChanges() && pkg !== this.pkg) {
      if (!(await confirmDialog('Discard changes?', 'The package that is open has changes that were not downloaded. Open the new one anyway?', 'Discard and open'))) return;
    }
    this.pkg = pkg;
    this.course = await withBusy('Reading course…', () => buildCourse(pkg));
    this.current = null;
    this.unsub && this.unsub();
    this.unsub = pkg.onChange(() => this.refreshMarkers());
    this.renderWorkspace();
    const first = this.course.items.find((i) => i.kind === 'syllabus') || this.course.items.find((i) => i.kind === 'page');
    if (pkg.changedPaths().length) this.showChanges();
    else if (first) this.openItem(first);
  }

  renderWorkspace() {
    clear(this.root);
    this.changeChip = h('button', { type: 'button', class: 'chip', onclick: () => this.showChanges() });
    const bar = h('div', { class: 'ws-bar' },
      h('div', { class: 'ws-title' },
        h('div', { class: 'ws-course' }, this.course.title),
        h('div', { class: 'ws-file muted' }, this.pkg.name)),
      this.changeChip,
      h('button', { type: 'button', class: 'btn', onclick: () => this.check() }, 'Check package'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => this.download() }, 'Download .imscc'),
      h('button', { type: 'button', class: 'btn btn-ghost', title: 'Close this package', onclick: () => this.close() }, 'Close'));

    this.search = h('input', { type: 'search', class: 'input', placeholder: 'Filter by title…', 'aria-label': 'Filter content' });
    this.search.addEventListener('input', () => this.renderOutline());
    const modes = [['modules', 'Modules'], ['assignments', 'Assignments'], ['files', 'Files'], ['all', 'All content']];
    const seg = h('div', { class: 'seg seg-fill', role: 'tablist', 'aria-label': 'Browse by' },
      modes.map(([m, label]) => h('button', {
        type: 'button', role: 'tab', class: 'seg-btn', 'aria-selected': String(this.outlineMode === m),
        onclick: () => { this.outlineMode = m; seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.m === m))); this.renderOutline(); },
        dataset: { m },
      }, label)));
    // The syllabus sits above the tabs so it is one click away from every view.
    const syl = this.course.items.find((i) => i.kind === 'syllabus');
    this.pinned = h('nav', { class: 'outline-pinned', 'aria-label': 'Syllabus', hidden: !syl }, syl ? this.outlineEntry(syl) : null);
    this.outline = h('nav', { class: 'outline', 'aria-label': 'Course content' });
    this.pane = h('section', { class: 'pane' });
    this.root.append(bar, splitLayout(h('aside', { class: 'sidebar' }, this.pinned, seg, this.search, this.outline), this.pane));
    this.renderOutline();
    this.refreshMarkers();
  }

  close() {
    const doClose = () => { this.flush(); this.pkg = null; this.course = null; this.unsub && this.unsub(); this.renderStart(); };
    if (this.hasUnsavedChanges()) {
      confirmDialog('Close package?', 'Your changes have not been downloaded and will be lost.', 'Close without saving').then((ok) => ok && doClose());
    } else doClose();
  }

  itemModified(it) { return it.isModified ? it.isModified() : it.paths.some((p) => this.pkg.isModified(p)); }

  // Course items plus the module rename entries, by key.
  findByKey(key) {
    return this.course.items.find((i) => i.key === key) || this.course.modules.map((m) => m.edit).find((e) => e && e.key === key);
  }

  moduleSummary(mod) {
    const ed = mod.edit;
    const label = (ed ? ed.title : mod.title) || 'Module';
    if (!ed) return h('summary', {}, label);
    return h('summary', { class: 'ol-mod-head' + (this.current === ed ? ' active' : ''), dataset: { key: ed.key } },
      h('span', { class: 'ol-label' }, label),
      h('span', { class: 'mod-dot', title: 'Edited', hidden: !this.itemModified(ed) }),
      h('button', {
        type: 'button', class: 'ol-mod-edit', title: 'Rename module', 'aria-label': `Rename module ${label}`,
        onclick: (e) => { e.preventDefault(); e.stopPropagation(); this.openItem(ed); },
      }, '✎'));
  }

  outlineEntry(it, label, depth = 0) {
    return h('button', {
      type: 'button', class: 'ol-item' + (this.current === it ? ' active' : ''), style: `--depth:${depth}`,
      dataset: { key: it.key }, onclick: () => this.openItem(it),
    }, h('span', { class: 'kind-dot kind-' + it.kind, title: KIND_LABELS[it.kind] }), h('span', { class: 'ol-label' }, label || it.title),
    h('span', { class: 'mod-dot', title: 'Edited', hidden: !this.itemModified(it) }));
  }

  renderOutline() {
    const q = (this.search.value || '').trim().toLowerCase();
    const match = (t) => !q || (t || '').toLowerCase().includes(q);
    const byTitle = (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true });
    const ofKind = (kind) => this.course.items.filter((i) => i.kind === kind && match(i.title)).sort(byTitle);
    const empty = (text) => this.outline.append(h('p', { class: 'muted small pad' }, text));
    clear(this.outline);
    if (this.outlineMode === 'modules') {
      for (const mod of this.course.modules) {
        const rows = [];
        const walk = (nodes, depth) => {
          for (const n of nodes) {
            if (n.item) { if (match(n.title) || match(n.item.title)) rows.push(this.outlineEntry(n.item, n.title, depth)); }
            else if (!n.ref && match(n.title)) rows.push(h('div', { class: 'ol-sub', style: `--depth:${depth}` }, n.title));
            walk(n.children, depth + 1);
          }
        };
        walk(mod.children, 0);
        const modTitle = mod.edit ? mod.edit.title : mod.title;
        if (!rows.length && q && !match(modTitle)) continue;
        const det = h('details', { class: 'ol-module', open: true }, this.moduleSummary(mod), rows);
        this.outline.append(det);
      }
      if (!this.course.modules.length) empty('This export has no modules. Use “All content”.');
    } else if (this.outlineMode === 'assignments') {
      const its = ofKind('assignment');
      this.outline.append(...its.map((i) => this.outlineEntry(i)));
      if (!its.length) empty(q ? 'No assignments match.' : 'This export has no assignments.');
    } else if (this.outlineMode === 'files') {
      // Group by folder, with the folder path as the heading and the file name as the label.
      const folders = new Map();
      for (const it of this.course.items) {
        if (it.kind !== 'file' || !match(it.title)) continue;
        const cut = it.title.lastIndexOf('/');
        const dir = cut < 0 ? '' : it.title.slice(0, cut);
        if (!folders.has(dir)) folders.set(dir, []);
        folders.get(dir).push([it, it.title.slice(cut + 1)]);
      }
      const dirs = [...folders.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      for (const dir of dirs) {
        const rows = folders.get(dir).sort((a, b) => a[1].localeCompare(b[1], undefined, { numeric: true }));
        this.outline.append(h('details', { class: 'ol-module', open: true },
          h('summary', {}, `${dir || 'Course files'} (${rows.length})`), rows.map(([it, name]) => this.outlineEntry(it, name))));
      }
      if (!dirs.length) empty(q ? 'No files match.' : 'This export has no files.');
    } else {
      for (const kind of KIND_ORDER) {
        if (kind === 'syllabus') continue;
        const its = ofKind(kind);
        if (!its.length) continue;
        this.outline.append(h('details', { class: 'ol-module', open: kind !== 'file' && kind !== 'lti' },
          h('summary', {}, `${KIND_LABELS[kind]} (${its.length})`), its.map((i) => this.outlineEntry(i))));
      }
    }
  }

  refreshMarkers() {
    if (!this.pkg) return;
    const n = this.pkg.changedPaths().length;
    this.changeChip.textContent = n ? `${n} changed file${n === 1 ? '' : 's'}` : 'No changes';
    this.changeChip.classList.toggle('chip-active', n > 0);
    for (const el of this.root.querySelectorAll('.sidebar [data-key]')) {
      const it = this.findByKey(el.dataset.key);
      const dot = it && el.querySelector('.mod-dot');
      if (dot) dot.hidden = !this.itemModified(it);
    }
    if (this.itemHeader) this.itemHeader();
  }

  flush() {
    if (this.pending) { const p = this.pending; this.pending = null; return p.flush(); }
    return null;
  }

  async openItem(it) {
    await this.flush();
    this.current = it;
    for (const el of this.root.querySelectorAll('.sidebar [data-key]')) el.classList.toggle('active', el.dataset.key === it.key);
    clear(this.pane);
    this.pane.scrollTop = 0;

    const titleEl = h('h2', { class: 'item-title' }, it.title);
    const modBadge = h('span', { class: 'badge badge-mod' }, 'Edited');
    const revertBtn = h('button', { type: 'button', class: 'btn btn-sm', onclick: () => this.revertItem(it) }, 'Revert item');
    this.itemHeader = () => {
      const m = this.itemModified(it);
      modBadge.hidden = !m;
      revertBtn.hidden = !m;
    };
    this.itemHeader();
    this.pane.append(h('header', { class: 'item-head' },
      h('div', {}, h('span', { class: 'badge kind-' + it.kind }, KIND_LABELS[it.kind]),
        it.state && it.state !== 'active' && it.state !== 'published' ? h('span', { class: 'badge badge-state' }, it.state) : null, modBadge),
      titleEl,
      h('div', { class: 'item-paths muted small' }, it.paths.join(' · ')),
      h('div', { class: 'item-actions' }, revertBtn)));
    if (it.note) this.pane.append(h('p', { class: 'note' }, it.note));

    if (it.fields.length) {
      const form = h('div', { class: 'fields' });
      for (const f of it.fields) {
        const id = 'f-' + f.id;
        const input = h('input', {
          id, class: 'input',
          type: f.type === 'datetime' ? 'datetime-local' : f.type === 'number' ? 'text' : f.type === 'url' ? 'url' : 'text',
          inputmode: f.type === 'number' ? 'decimal' : null,
        });
        const err = h('div', { class: 'field-err', hidden: true });
        input.value = await f.get(this.pkg);
        const save = debounce(async () => {
          const v = input.value;
          if (f.type === 'number' && v.trim() !== '' && !/^-?\d+(\.\d+)?$/.test(v.trim())) { err.textContent = 'Enter a number, like 10 or 12.5'; err.hidden = false; return; }
          if (f.id === 'title' && !v.trim()) { err.textContent = 'Title cannot be empty'; err.hidden = false; return; }
          err.hidden = true;
          try { await f.set(this.pkg, f.type === 'number' ? v.trim() : v); } catch (e) { err.textContent = 'Could not save: ' + (e.message || e); err.hidden = false; return; }
          if (f.id === 'title') { it.title = v; titleEl.textContent = v; this.renderOutline(); }
        }, 400);
        input.addEventListener('input', () => { this.pending = save; save(); });
        input.addEventListener('blur', () => { if (this.pending === save) this.flush(); });
        const wide = f.type === 'text' || f.type === 'url';
        form.append(h('div', { class: 'field' + (wide ? ' field-wide' : '') }, h('label', { for: id, class: 'field-label' }, f.label), input, err));
      }
      this.pane.append(form);
    }

    if (it.body) this.renderBody(it);
    else if (it.kind === 'file') await this.renderFile(it);
    if (it.kind === 'quiz') await this.renderQuizQuestions(it);
    if (!it.body && it.paths.some((p) => this.pkg.isModified(p))) this.pane.append(this.changesFor(it.paths));
  }

  renderBody(it) {
    const tabs = [['visual', 'Visual'], ['html', 'HTML'], ['preview', 'Preview'], ['changes', 'Changes']];
    const tabBar = h('div', { class: 'tabs', role: 'tablist' });
    const panel = h('div', { class: 'tab-panel' });
    const show = async (tab) => {
      await this.flush();
      this.bodyTab = tab;
      tabBar.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
      clear(panel);
      const body = await it.body.get(this.pkg);
      const commit = async (html) => { if (this.current === it) await it.body.set(this.pkg, html); };
      if (tab === 'visual') {
        const ed = new VisualEditor(panel, { pkg: this.pkg, pickLink: (cur) => pickLink(this.course, cur), onChange: () => { this.pending = save; save(); } });
        const save = debounce(() => commit(ed.getHtml()), 500);
        await ed.load(body);
      } else if (tab === 'html') {
        const ta = h('textarea', { class: 'code', spellcheck: 'false', 'aria-label': 'HTML source' });
        ta.value = body;
        const save = debounce(() => commit(ta.value), 500);
        ta.addEventListener('input', () => { this.pending = save; save(); });
        panel.append(h('p', { class: 'muted small' }, it.body.kind === 'xml-text'
          ? 'This is the HTML stored inside the XML file. It is escaped automatically when saved.'
          : 'This is the content of the page body. The <head> and Canvas metadata are kept as they are.'), ta);
      } else if (tab === 'preview') {
        const frame = h('iframe', { class: 'preview-frame', title: 'Preview' });
        panel.append(h('p', { class: 'muted small' }, 'Links to other course content open that item. Dashed links are Canvas-internal.'), frame);
        await renderPreview(frame, body, this.pkg, {
          course: this.course,
          onNavigate: (target) => this.openItem(target),
          onMissing: (what, info) => toast(info || `That link points to ${what}, which is not in this export.`, 'warn'),
        });
      } else {
        panel.append(this.changesFor(it.paths));
      }
    };
    for (const [id, label] of tabs) {
      tabBar.append(h('button', { type: 'button', role: 'tab', class: 'tab', dataset: { tab: id }, onclick: () => show(id) }, label));
    }
    this.pane.append(tabBar, panel);
    show(this.bodyTab);
  }

  async renderFile(it) {
    const path = it.paths[0];
    const mime = mimeFor(path);
    const url = await blobUrlFor(this.pkg, path);
    const box = h('div', { class: 'file-view' });
    box.append(h('p', {}, `${formatBytes(this.pkg.size(path))} · ${mime}`),
      h('a', { class: 'btn btn-sm', href: url, download: path.split('/').pop() }, 'Download file'));
    if (mime.startsWith('image/')) box.append(h('img', { src: url, alt: it.title, class: 'file-img' }));
    else if (mime === 'application/pdf') box.append(h('iframe', { src: url, class: 'preview-frame', title: it.title }));
    else if (mime.startsWith('video/')) box.append(h('video', { src: url, controls: true, class: 'file-img' }));
    else if (mime.startsWith('audio/')) box.append(h('audio', { src: url, controls: true }));
    box.append(h('p', { class: 'muted small' }, 'Files are read-only here. Replace files in Canvas itself.'));
    this.pane.append(box);
  }

  async renderQuizQuestions(it) {
    const qtiPath = it.paths.find((p) => /assessment_qti\.xml$/.test(p)) || it.paths.find((p) => /\.qti$/.test(p));
    if (!qtiPath) return;
    const { doc } = parseXml(await this.pkg.readText(qtiPath));
    if (!doc) return;
    const items = descendantsByName(doc.documentElement, 'item');
    const box = h('details', { class: 'quiz-qs' }, h('summary', {}, `Questions (${items.length}, read-only)`));
    const ol = h('ol', {});
    for (const q of items) {
      const mat = descendantsByName(q, 'mattext')[0];
      const html = mat ? mat.textContent : '';
      const tmp = new DOMParser().parseFromString(html, 'text/html');
      ol.append(h('li', {}, h('strong', {}, q.getAttribute('title') || 'Question'), ' — ', (tmp.body.textContent || '').trim().slice(0, 400)));
    }
    box.append(ol);
    this.pane.append(box);
  }

  changesFor(paths) {
    const box = h('div', { class: 'changes' });
    const changed = paths.filter((p) => this.pkg.isModified(p));
    if (!changed.length) { box.append(h('p', { class: 'muted' }, 'No changes in this item yet.')); return box; }
    (async () => {
      for (const p of changed) {
        const head = h('div', { class: 'change-head' }, h('code', {}, p),
          h('button', { type: 'button', class: 'btn btn-sm', onclick: async () => { this.pkg.revert(p); this.reopen(); } }, 'Revert file'));
        box.append(head);
        if (isTextPath(p)) {
          const [a, b] = await Promise.all([this.pkg.readOriginalText(p), this.pkg.readText(p)]);
          box.append(renderDiff(lineDiff(a || '', b || '')));
        } else box.append(h('p', { class: 'muted' }, 'Binary file changed.'));
      }
    })();
    return box;
  }

  async reopen() {
    // Rebuild after a revert so titles and fields reflect the file contents.
    const key = this.current && this.current.key;
    this.course = await buildCourse(this.pkg);
    this.renderOutline();
    this.refreshMarkers();
    const it = key && this.findByKey(key);
    if (it) this.openItem(it); else this.showChanges();
  }

  async revertItem(it) {
    if (!(await confirmDialog('Revert item?', `Undo all changes to “${it.title}”?`, 'Revert'))) return;
    this.pending && this.pending.cancel();
    this.pending = null;
    if (it.revert) await it.revert(this.pkg);
    else for (const p of it.paths) this.pkg.revert(p);
    this.reopen();
  }

  async showChanges() {
    await this.flush();
    this.current = null;
    this.itemHeader = null;
    for (const el of this.root.querySelectorAll('.sidebar [data-key]')) el.classList.remove('active');
    clear(this.pane);
    const changed = this.pkg.changedPaths();
    this.pane.append(h('header', { class: 'item-head' }, h('h2', { class: 'item-title' }, 'All changes'),
      h('p', { class: 'muted' }, changed.length ? `${changed.length} file(s) differ from the original export.` : 'Nothing has been changed yet.'),
      changed.length ? h('div', { class: 'item-actions' }, h('button', {
        type: 'button', class: 'btn btn-sm', onclick: async () => {
          if (await confirmDialog('Revert everything?', 'Undo every change in this package?', 'Revert all')) { this.pkg.revertAll(); this.reopen(); }
        },
      }, 'Revert all')) : null));
    for (const p of changed) {
      const it = this.course.items.find((i) => i.paths.includes(p));
      this.pane.append(h('h3', { class: 'change-group' }, it
        ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); this.openItem(it); } }, describePath(this.course, p))
        : describePath(this.course, p)));
      this.pane.append(this.changesFor([p]));
    }
  }

  async check() {
    await this.flush();
    const result = await withBusy('Checking package…', () => validateAgainstOriginal(this.pkg));
    await showValidation(result, { allowAction: false });
  }

  async download() {
    await this.flush();
    const result = await withBusy('Checking package…', () => validateAgainstOriginal(this.pkg));
    const proceed = await showValidation(result, { actionLabel: 'Download .imscc' });
    if (!proceed) return;
    const blob = await withBusy('Building package…', (progress) => this.pkg.generate({ type: 'blob', onProgress: progress }));
    const base = this.pkg.name.replace(/\.(imscc|zip)$/i, '');
    downloadBlob(blob, `${base}-edited.imscc`);
    toast('Package downloaded. Import it in Canvas via Settings → Import Course Content → Canvas Course Export Package.', 'ok');
  }
}
