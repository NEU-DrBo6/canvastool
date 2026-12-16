// "Review & Edit" view.

import { h, clear, debounce, withBusy, toast, downloadBlob, dropZone, splitLayout } from './dom.js';
import { CanvasPackage } from '../package.js';
import { buildCourse, KIND_LABELS, KIND_ORDER, describePath, parseCanvasDate, pointsPossible, workflowStates } from '../course.js';

const MODULE_META = 'course_settings/module_meta.xml';
import { validateAgainstOriginal } from '../validate.js';
import { lineDiff } from '../diff.js';
import { formatBytes, isTextPath, parseXml, descendantsByName } from '../util.js';
import { VisualEditor } from './richtext.js';
import { renderPreview, blobUrlFor, mimeFor } from './content.js';
import { renderDiff, showValidation, pickLink, confirmDialog } from './widgets.js';
import { Autosaver, packageId, listSessions, getSession, getOriginal, deleteSession, applySession } from '../autosave.js';
import { ALT, MOD, primary, altOnly, isTyping, shortcutsBlocked, shortcutHint, showShortcuts } from './shortcuts.js';

const TABS = [['visual', 'Visual'], ['html', 'HTML'], ['preview', 'Preview'], ['changes', 'Changes']];

export class EditorView {
  constructor(root) {
    this.root = root;
    this.pkg = null;
    this.course = null;
    this.current = null;
    this.outlineMode = 'modules';
    this.hideUnpublished = readPref('hideUnpublished') === '1';
    this.bodyTab = 'visual';
    this.pending = null; // pending debounced commit
    this.autosave = null; // keeps edits in the browser, see autosave.js
    this.showTab = null;  // switches the body tab of the open item
    this.renderStart();
    document.addEventListener('keydown', (e) => this.onKey(e));
  }

  hasUnsavedChanges() { return !!(this.pkg && this.pkg.changedPaths().length); }

  // Leaving the page loses work only if the edits are not (yet) in browser storage.
  unloadRisk() {
    if (!this.hasUnsavedChanges()) return false;
    return !this.autosave || !this.autosave.safe || !!this.pending;
  }

  // Writes pending edits now (page is being hidden or closed).
  async saveNow() {
    await this.flush();
    if (this.autosave) await this.autosave.flush();
  }

  renderStart() {
    clear(this.root);
    this.root.append(h('div', { class: 'start' },
      h('div', { class: 'start-text' },
        h('h1', {}, 'Review a Canvas export'),
        h('p', {}, 'Open a course export (.imscc) to read through the whole course: modules, pages, assignments, rubrics, discussions and quizzes. CanvasTool is mainly a viewer. You can fix small things in the text, then download a package to import back into Canvas.'),
        h('div', { class: 'scope' },
          h('div', { class: 'scope-yes' }, h('h2', {}, 'You can change'),
            h('ul', {},
              h('li', {}, 'Text of pages, assignments, discussions, announcements, the syllabus and quiz descriptions'),
              h('li', {}, 'Titles, points and dates of assignments'),
              h('li', {}, 'Module names, text headers in modules, web link titles and URLs'),
              h('li', {}, 'Whether items and modules are published'))),
          h('div', { class: 'scope-no' }, h('h2', {}, 'Change in Canvas instead'),
            h('ul', {},
              h('li', {}, 'Adding, deleting or moving items and modules'),
              h('li', {}, 'Quiz questions and rubrics'),
              h('li', {}, 'Files, external tools and course settings')))),
        h('ul', { class: 'bullets' },
          h('li', {}, 'Everything happens in your browser. The file is never uploaded anywhere.'),
          h('li', {}, 'Only the files you edit change. Every other file in the package is written back byte-for-byte.'),
          h('li', {}, 'Before downloading, the package is checked so your edits cannot break the import.'),
          h('li', {}, 'Edits are saved in this browser as you type, so closing the tab does not lose them. They are cleared once you download the package.'))),
      h('div', { class: 'start-side' },
        this.resumeBox = h('div', { class: 'resume', hidden: true }),
        dropZone({ title: 'Open a Canvas export', onFile: (f) => this.loadFile(f) }))));
    this.renderResume();
  }

  // "Pick up where you left off": sessions saved in the browser.
  async renderResume() {
    const box = this.resumeBox;
    const sessions = await listSessions();
    if (!box || !box.isConnected) return;
    clear(box);
    box.hidden = !sessions.length;
    if (!sessions.length) return;
    const when = (t) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    box.append(h('h2', {}, 'Pick up where you left off'), h('p', { class: 'muted small' }, 'These edits were saved in this browser and have not been downloaded yet.'));
    for (const ses of sessions) {
      const discard = async () => {
        if (!(await confirmDialog('Discard saved edits?', `Delete the ${ses.count} changed file(s) saved for “${ses.title}”? This cannot be undone.`, 'Discard'))) return;
        await deleteSession(ses.id);
        this.renderResume();
      };
      box.append(h('div', { class: 'resume-item' },
        h('div', { class: 'resume-text' },
          h('div', { class: 'resume-title' }, ses.title),
          h('div', { class: 'muted small' }, `${ses.name} · ${ses.count} changed file${ses.count === 1 ? '' : 's'} · saved ${when(ses.savedAt)}`),
          ses.hasOriginal ? null : h('div', { class: 'muted small' }, 'Open this export again to get these edits back.')),
        h('div', { class: 'resume-actions' },
          ses.hasOriginal ? h('button', { type: 'button', class: 'btn btn-primary btn-sm', onclick: () => this.resume(ses) }, 'Resume') : null,
          h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: discard }, 'Discard'))));
    }
  }

  async resume(ses) {
    try {
      const pkg = await withBusy('Opening saved edits…', async () => {
        const bytes = await getOriginal(ses.id);
        if (!bytes) throw new Error('The saved copy of this export is gone. Open the export again to get these edits back.');
        const p = await CanvasPackage.load(bytes, ses.name);
        applySession(p, ses);
        return p;
      });
      await this.open(pkg, { restored: true });
      toast(`Restored ${ses.count} changed file${ses.count === 1 ? '' : 's'}.`, 'ok');
    } catch (e) {
      console.error(e);
      toast(e.message || String(e), 'error');
    }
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

  async open(pkg, { restored = false } = {}) {
    if (this.hasUnsavedChanges() && pkg !== this.pkg) {
      if (this.autosave && this.autosave.safe) {
        toast('The edits to the previous package stay saved in this browser. Resume them from the start page.');
      } else if (!(await confirmDialog('Discard changes?', 'The package that is open has changes that were not downloaded. Open the new one anyway?', 'Discard and open'))) return;
    }
    await this.flush();
    if (this.autosave) { await this.autosave.stop(); this.autosave = null; }

    // The same export was edited before and the edits were not downloaded: offer them back.
    if (!restored && !pkg.changedPaths().length) {
      const ses = await getSession(packageId(pkg));
      if (ses) {
        const when = new Date(ses.savedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
        const ok = await confirmDialog('Restore your edits?',
          `This export has ${ses.count} changed file${ses.count === 1 ? '' : 's'} saved in this browser from ${when} that were never downloaded. Restore them?`,
          'Restore edits', 'Open without them');
        if (ok) { applySession(pkg, ses); toast(`Restored ${ses.count} changed file${ses.count === 1 ? '' : 's'}.`, 'ok'); }
      }
    }

    this.pkg = pkg;
    this.course = await withBusy('Reading course…', () => buildCourse(pkg));
    this.autosave = new Autosaver(pkg, { title: this.course.title });
    this.autosave.onError = () => toast('Your edits could not be saved in this browser. Download the package before closing the tab.', 'warn');
    this.autosave.onSaved = () => this.refreshSaveState();
    // A package that arrives with edits (from Compare, or restored) is saved straight away.
    if (pkg.changedPaths().length) { this.autosave.schedule(); this.autosave.flush(); }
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
      this.saveState = h('span', { class: 'save-state muted small', 'aria-live': 'polite' }),
      this.changeChip,
      h('button', { type: 'button', class: 'btn', onclick: () => this.check() }, 'Check package'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => this.download() }, 'Download .imscc'),
      h('button', { type: 'button', class: 'btn btn-ghost', title: 'Close this package', onclick: () => this.close() }, 'Close'));

    this.search = h('input', { type: 'search', class: 'input', placeholder: 'Filter by title…', 'aria-label': 'Filter content' });
    this.search.addEventListener('input', () => this.renderOutline());
    const hideBox = h('input', { type: 'checkbox', checked: this.hideUnpublished });
    hideBox.addEventListener('change', () => {
      this.hideUnpublished = hideBox.checked;
      writePref('hideUnpublished', hideBox.checked ? '1' : '0');
      this.renderOutline();
    });
    const hideToggle = h('label', { class: 'hide-unpub small', title: 'Unpublished content is greyed out. Tick to leave it out of the navigation.' },
      hideBox, ' Hide unpublished', this.unpubCount = h('span', { class: 'muted' }));
    const modes = [['modules', 'Modules'], ['assignments', 'Assignments'], ['discussions', 'Discussions'], ['files', 'Files'], ['all', 'All']];
    const seg = h('div', { class: 'seg seg-fill', role: 'tablist', 'aria-label': 'Browse by' },
      modes.map(([m, label]) => h('button', {
        type: 'button', role: 'tab', class: 'seg-btn', 'aria-selected': String(this.outlineMode === m),
        onclick: () => { this.outlineMode = m; seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.m === m))); this.renderOutline(); },
        dataset: { m },
      }, label)));
    // The syllabus and the grading overview sit above the tabs so they are one click away from every view.
    const syl = this.course.items.find((i) => i.kind === 'syllabus');
    const grading = this.course.gradingEntry;
    this.pinned = h('nav', { class: 'outline-pinned', 'aria-label': 'Syllabus and grading', hidden: !syl && !grading },
      syl ? this.outlineEntry(syl) : null, grading ? this.outlineEntry(grading) : null);
    this.outline = h('nav', { class: 'outline', 'aria-label': 'Course content' });
    this.pane = h('section', { class: 'pane' });
    this.search.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); this.search.value = ''; this.renderOutline(); this.search.blur(); }
      else if (e.key === 'Enter') { e.preventDefault(); const first = this.visibleEntries()[0]; if (first) { this.openItem(this.findByKey(first.dataset.key)); first.focus(); } }
    });
    const hint = shortcutHint([
      [[[ALT, '↑'], [ALT, '↓']], 'previous / next item'],
      [[[MOD, 'S']], 'download'],
    ], () => this.showShortcuts());
    this.root.append(bar, splitLayout(h('aside', { class: 'sidebar' }, this.pinned, seg, this.search, hideToggle, this.outline, hint), this.pane));
    this.renderOutline();
    this.refreshMarkers();
  }

  async close() {
    await this.flush();
    const doClose = async (keep) => {
      if (this.autosave) { await (keep ? this.autosave.stop() : this.autosave.discard()); this.autosave = null; }
      this.pkg = null; this.course = null; this.showTab = null;
      this.unsub && this.unsub();
      this.renderStart();
    };
    if (!this.hasUnsavedChanges()) return doClose(false);
    if (this.autosave && !this.autosave.failed) {
      // The edits are in browser storage: closing keeps them for later.
      await doClose(true);
      toast('Your edits stay saved in this browser. Resume or discard them here on the start page.');
    } else if (await confirmDialog('Close package?', 'Your changes have not been downloaded and could not be saved in this browser. They will be lost.', 'Close without saving')) {
      await doClose(false);
    }
  }

  itemModified(it) {
    if (it.publish && it.publish.current !== it.publish.original) return true;
    return it.isModified ? it.isModified() : it.paths.some((p) => this.pkg.isModified(p));
  }

  // Course items plus the module rename entries, by key.
  findByKey(key) {
    return this.course.items.find((i) => i.key === key)
      || this.course.titleEdits.find((e) => e.key === key)
      || (this.course.gradingEntry && this.course.gradingEntry.key === key ? this.course.gradingEntry : null);
  }

  moduleSummary(mod) {
    const ed = mod.edit;
    const label = (ed ? ed.title : mod.title) || 'Module';
    const unpub = mod.unpublished ? { title: 'Unpublished module' } : {};
    if (!ed) return h('summary', { class: mod.unpublished ? 'unpub' : null, ...unpub }, label);
    return h('summary', { class: 'ol-mod-head' + (this.current === ed ? ' active' : '') + (mod.unpublished ? ' unpub' : ''), dataset: { key: ed.key }, ...unpub },
      h('span', { class: 'ol-label' }, label),
      h('span', { class: 'mod-dot', title: 'Edited', hidden: !this.itemModified(ed) }),
      h('button', {
        type: 'button', class: 'ol-mod-edit', title: 'Rename module', 'aria-label': `Rename module ${label}`,
        onclick: (e) => { e.preventDefault(); e.stopPropagation(); this.openItem(ed); },
      }, '✎'));
  }

  // A text header inside a module. Hover shows ✎ to change its text.
  subheaderEntry(n, depth, why) {
    const ed = n.edit;
    const label = (ed ? ed.title : n.title) || 'Text header';
    const cls = 'ol-sub' + (why ? ' unpub' : '');
    if (!ed) return h('div', { class: cls, style: `--depth:${depth}`, title: why }, label);
    return h('div', {
      class: cls + ' ol-mod-head' + (this.current === ed ? ' active' : ''), style: `--depth:${depth}`, title: why, dataset: { key: ed.key },
    }, h('span', { class: 'ol-label' }, label),
    h('span', { class: 'mod-dot', title: 'Edited', hidden: !this.itemModified(ed) }),
    h('button', {
      type: 'button', class: 'ol-mod-edit', title: 'Change header text', 'aria-label': `Change text header ${label}`,
      onclick: (e) => { e.stopPropagation(); this.openItem(ed); },
    }, '✎'));
  }

  // why: the reason the entry is unpublished (greyed out), or null.
  outlineEntry(it, label, depth = 0, why = it.unpublished ? 'Unpublished' : null) {
    return h('button', {
      type: 'button', class: 'ol-item' + (this.current === it ? ' active' : '') + (why ? ' unpub' : ''), style: `--depth:${depth}`,
      dataset: { key: it.key }, onclick: () => this.openItem(it), title: why,
    }, h('span', { class: 'kind-dot kind-' + it.kind, title: KIND_LABELS[it.kind] }), h('span', { class: 'ol-label' }, label || it.title),
    groupBadge(it.group),
    dueBadge(it.due),
    h('span', { class: 'mod-dot', title: 'Edited', hidden: !this.itemModified(it) }));
  }

  renderOutline() {
    const q = (this.search.value || '').trim().toLowerCase();
    const match = (t) => !q || (t || '').toLowerCase().includes(q);
    const byTitle = (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true });
    const hide = this.hideUnpublished;
    const unpub = this.course.items.filter((i) => i.unpublished).length + this.course.modules.filter((m) => m.unpublished).length;
    if (this.unpubCount) this.unpubCount.textContent = ` (${unpub})`;
    const ofKind = (kind) => this.course.items.filter((i) => i.kind === kind && match(i.title) && !(hide && i.unpublished)).sort(byTitle);
    const empty = (text) => this.outline.append(h('p', { class: 'muted small pad' }, text));
    clear(this.outline);
    if (this.outlineMode === 'modules') {
      for (const mod of this.course.modules) {
        if (hide && mod.unpublished) continue;
        const rows = [];
        // Greyed out when the content, its module entry or the whole module is unpublished.
        const reason = (n) => (mod.unpublished ? 'In an unpublished module'
          : n.item && n.item.unpublished ? 'Unpublished' : n.unpublished ? 'Unpublished in this module' : null);
        const walk = (nodes, depth) => {
          for (const n of nodes) {
            const why = reason(n);
            if (hide && why) continue;
            if (n.item) { if (match(n.title) || match(n.item.title)) rows.push(this.outlineEntry(n.item, n.title, depth, why)); }
            else if (!n.ref && match(n.edit ? n.edit.title : n.title)) rows.push(this.subheaderEntry(n, depth, why));
            walk(n.children, depth + 1);
          }
        };
        walk(mod.children, 0);
        const modTitle = mod.edit ? mod.edit.title : mod.title;
        if (!rows.length && q && !match(modTitle)) continue;
        const det = h('details', { class: 'ol-module', open: true }, this.moduleSummary(mod), rows);
        this.outline.append(det);
      }
      if (!this.course.modules.length) empty('This export has no modules. Use “All”.');
    } else if (this.outlineMode === 'assignments') {
      // Like Canvas's Assignments page: every graded item, by assignment group.
      const { groups, ungrouped, weighted } = this.course.grading;
      const keep = (list) => list.filter((i) => match(i.title) && !(hide && i.unpublished)).sort(byTitle);
      const sections = [...groups.map((g) => [g.title + (weighted && g.weight !== null ? ` · ${fmtPct(g.weight)}` : ''), keep(g.items)]),
        [groups.length ? 'Not in an assignment group' : 'Assignments', keep(ungrouped)]];
      // Assignments the grading data missed (no settings file) still get listed.
      const placed = new Set([...groups.flatMap((g) => g.items), ...ungrouped]);
      sections[sections.length - 1][1].push(...ofKind('assignment').filter((i) => !placed.has(i)));
      let any = false;
      for (const [label, its] of sections) {
        if (!its.length) continue;
        any = true;
        this.outline.append(h('details', { class: 'ol-module', open: true },
          h('summary', {}, `${label} (${its.length})`), its.map((i) => this.outlineEntry(i))));
      }
      if (!any) empty(q ? 'No assignments match.' : 'This export has no assignments.');
    } else if (this.outlineMode === 'discussions') {
      let any = false;
      for (const [kind, label] of [['discussion', 'Discussions'], ['announcement', 'Announcements']]) {
        const its = ofKind(kind);
        if (!its.length) continue;
        any = true;
        this.outline.append(h('details', { class: 'ol-module', open: true },
          h('summary', {}, `${label} (${its.length})`), its.map((i) => this.outlineEntry(i))));
      }
      if (!any) empty(q ? 'No discussions or announcements match.' : 'This export has no discussions or announcements.');
    } else if (this.outlineMode === 'files') {
      // Group by folder, with the folder path as the heading and the file name as the label.
      const folders = new Map();
      for (const it of this.course.items) {
        if (it.kind !== 'file' || !match(it.title) || (hide && it.unpublished)) continue;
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
    this.refreshSaveState();
    this.changeChip.textContent = n ? `${n} changed file${n === 1 ? '' : 's'}` : 'No changes';
    this.changeChip.classList.toggle('chip-active', n > 0);
    for (const el of this.root.querySelectorAll('.sidebar [data-key]')) {
      const it = this.findByKey(el.dataset.key);
      const dot = it && el.querySelector('.mod-dot');
      if (dot) dot.hidden = !this.itemModified(it);
    }
    if (this.itemHeader) this.itemHeader();
  }

  // "Saved in this browser" next to the change counter.
  refreshSaveState() {
    if (!this.saveState || !this.pkg) return;
    const a = this.autosave;
    const n = this.pkg.changedPaths().length;
    if (!n) { this.saveState.textContent = ''; return; }
    if (a && a.failed) { this.saveState.textContent = 'Not saved in this browser'; this.saveState.className = 'save-state small save-bad'; return; }
    this.saveState.className = 'save-state muted small';
    this.saveState.textContent = !a || !a.safe ? 'Saving…' : '✓ Saved in this browser';
  }

  flush() {
    if (this.pending) { const p = this.pending; this.pending = null; return p.flush(); }
    return null;
  }

  async openItem(it) {
    await this.flush();
    this.current = it;
    this.showTab = null;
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
        (it.publish ? !it.publish.current : it.unpublished) ? h('span', { class: 'badge badge-state' }, 'Unpublished')
          : it.state && it.state !== 'active' && it.state !== 'published' ? h('span', { class: 'badge badge-state' }, it.state) : null,
        it.group ? h('span', { class: 'badge badge-group' }, 'Group') : null, modBadge),
      titleEl,
      h('div', { class: 'item-paths muted small' }, it.paths.join(' · ')),
      h('div', { class: 'item-actions' }, it.publish ? this.publishButton(it) : null, revertBtn)));
    if (it.note) this.pane.append(h('p', { class: 'note' }, it.note));
    if (it.assignmentGroup !== undefined) this.pane.append(this.gradingLine(it));
    if (it.group) this.pane.append(this.groupNote(it));
    if (it.publish && it.publish.mixed) {
      this.pane.append(h('p', { class: 'note note-warn' },
        'The published state is not the same everywhere it is stored (the item and its module entries disagree). Switching it once sets all of them to the same value.'));
    }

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
          if (f.id === 'due') { it.due = v ? { at: v, label: 'Due' } : null; this.renderOutline(); }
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
    if (it.rubricRef) await this.renderRubricSection(it);
    if (it.kind === 'grading') await this.renderGrading();
    if (!it.body && it.paths.some((p) => this.pkg.isModified(p))) this.pane.append(this.changesFor(it.paths));
  }

  renderBody(it) {
    const tabs = TABS;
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
        const ed = new VisualEditor(panel, {
          pkg: this.pkg, pickLink: (cur) => pickLink(this.course, cur), onChange: () => { this.pending = save; save(); },
          onKey: (e) => this.onKey(e),
        });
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
      const n = TABS.findIndex((t) => t[0] === id) + 1;
      tabBar.append(h('button', { type: 'button', role: 'tab', class: 'tab', dataset: { tab: id }, title: `${label} (${ALT}+${n})`, onclick: () => show(id) }, label));
    }
    this.pane.append(tabBar, panel);
    this.showTab = show;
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

  /* ---- rubrics: shown read-only, rubrics.xml is never written ---- */

  // Points the item is graded out of, read live so a Points edit is reflected.
  async gradePoints(it) {
    if (!it.gradedIn || !this.pkg.has(it.gradedIn)) return null;
    return pointsPossible(await this.pkg.readText(it.gradedIn));
  }

  pointsWarning(rubric, points, it) {
    if (rubric.points === null || points === null || Math.abs(rubric.points - points) < 1e-9) return null;
    return h('p', { class: 'note note-warn' },
      `The rubric totals ${fmtPoints(rubric.points)}, but ${it ? `“${it.title}”` : 'the assignment'} is worth ${fmtPoints(points)}. `
      + 'Canvas grades out of the assignment’s points. If that is not intended, change the points here or the rubric in Canvas.');
  }

  itemLink(it) {
    return h('button', { type: 'button', class: 'linklike', onclick: () => this.openItem(it) }, it.title);
  }

  // Where a graded item counts: its assignment group and that group's weight.
  gradingLine(it) {
    const g = it.assignmentGroup;
    const { weighted } = this.course.grading;
    const open = this.course.gradingEntry
      ? h('button', { type: 'button', class: 'linklike', onclick: () => this.openItem(this.course.gradingEntry) }, 'See grading')
      : null;
    return h('p', { class: 'grading-line muted small' },
      g ? ['Assignment group: ', h('strong', {}, g.title),
        weighted && g.weight !== null ? ` (${fmtPct(g.weight)} of the final grade)` : '']
        : 'Not in an assignment group',
      it.omitted ? ' · Does not count toward the final grade' : '',
      open ? [' · ', open] : null);
  }

  // Points of a graded item as they are now (they can be edited).
  async livePoints(it) {
    const file = it.kind === 'quiz' ? it.metaPath : it.gradedIn;
    if (!file || !this.pkg.has(file)) return it.points ?? null;
    return pointsPossible(await this.pkg.readText(file));
  }

  // The grading overview: assignment groups, weights, drop rules, each item's
  // share of the final grade, and the letter-grade scheme. Read-only.
  async renderGrading() {
    const { weighted, groups, ungrouped, scheme } = this.course.grading;
    const pts = new Map();
    for (const it of [...groups.flatMap((g) => g.items), ...ungrouped]) pts.set(it, await this.livePoints(it));
    // Canvas leaves unpublished items and items that do not count out of the grade.
    const counts = (i) => !i.omitted && !i.unpublished;
    const counted = (list) => list.filter(counts);
    const sum = (list) => counted(list).reduce((s, i) => s + (pts.get(i) || 0), 0);
    const allPoints = sum([...groups.flatMap((g) => g.items), ...ungrouped]);
    // Weighted: Canvas leaves out groups with nothing to grade and scales the rest up to 100%.
    const live = groups.filter((g) => sum(g.items) > 0);
    const liveWeight = live.reduce((s, g) => s + (g.weight || 0), 0);
    const weightSum = groups.reduce((s, g) => s + (g.weight || 0), 0);
    const share = (it, g) => {
      if (!counts(it) || !pts.get(it)) return null;
      if (!weighted) return allPoints ? (100 * pts.get(it)) / allPoints : null;
      if (!g || !liveWeight) return null;
      return ((g.weight || 0) / liveWeight) * 100 * (pts.get(it) / sum(g.items));
    };
    const rules = (g) => [
      g.dropLowest ? `Drop the lowest ${g.dropLowest}` : null,
      g.dropHighest ? `Drop the highest ${g.dropHighest}` : null,
      g.neverDrop.length ? `Never drop ${g.neverDrop.length} item${g.neverDrop.length === 1 ? '' : 's'}` : null,
    ].filter(Boolean).join(' · ');

    this.pane.append(h('p', { class: 'note' }, weighted
      ? 'The final grade is weighted by assignment group: each group counts for its percentage, whatever its points.'
      : 'Assignment groups are not weighted: the final grade is the points earned out of all points possible.'));
    if (weighted && groups.length && Math.abs(weightSum - 100) > 1e-6) {
      this.pane.append(h('p', { class: 'note note-warn' },
        `The group weights add up to ${fmtPct(weightSum)}, not 100%. Canvas still uses them as they are, so a full score gives ${fmtPct(weightSum)}.`));
    }

    if (groups.length) {
      this.pane.append(h('h3', { class: 'section-head' }, 'Assignment groups'),
        h('div', { class: 'rubric-wrap' }, h('table', { class: 'grading' },
          h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Group'), weighted ? h('th', { scope: 'col', class: 'num' }, 'Weight') : null,
            h('th', { scope: 'col', class: 'num' }, 'Items'), h('th', { scope: 'col', class: 'num' }, 'Points'), h('th', { scope: 'col' }, 'Rules'))),
          h('tbody', {}, groups.map((g) => h('tr', {},
            h('th', { scope: 'row' }, g.title), weighted ? h('td', { class: 'num' }, g.weight === null ? '—' : fmtPct(g.weight)) : null,
            h('td', { class: 'num' }, String(g.items.length)), h('td', { class: 'num' }, fmtPoints(sum(g.items))),
            h('td', { class: 'small' }, rules(g) || h('span', { class: 'muted' }, '—'))))),
          h('tfoot', {}, h('tr', {}, h('th', { scope: 'row' }, 'Total'), weighted ? h('td', { class: 'num' }, fmtPct(weightSum)) : null,
            h('td', { class: 'num' }, String(groups.reduce((s, g) => s + g.items.length, 0) + ungrouped.length)),
            h('td', { class: 'num' }, fmtPoints(allPoints)), h('td', {}))))));
    }

    // Each group's items with their points and share of the final grade.
    const itemTable = (list, g) => h('div', { class: 'rubric-wrap' }, h('table', { class: 'grading' },
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Item'), h('th', { scope: 'col', class: 'num' }, 'Points'),
        h('th', { scope: 'col', class: 'num', title: 'Before dropped scores, assuming every item is graded' }, 'Share of grade'))),
      h('tbody', {}, [...list].sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true })).map((it) => {
        const s = share(it, g);
        return h('tr', { class: it.unpublished ? 'unpub' : null },
          h('td', {}, h('span', { class: 'kind-dot kind-' + it.kind, title: KIND_LABELS[it.kind] }), ' ', this.itemLink(it),
            it.group ? [' ', groupBadge(it.group)] : null,
            it.unpublished ? h('span', { class: 'muted small' }, ' · unpublished, not counted') : null,
            it.omitted ? h('span', { class: 'muted small' }, ' · does not count') : null,
            g && g.neverDrop.includes(it.resourceId) ? h('span', { class: 'muted small' }, ' · never dropped') : null),
          h('td', { class: 'num' }, pts.get(it) === null ? '—' : fmtPoints(pts.get(it))),
          h('td', { class: 'num' }, s === null ? '—' : fmtPct(s)));
      }))));
    for (const g of groups) {
      const head = g.title + (weighted && g.weight !== null ? ` · ${fmtPct(g.weight)}` : '');
      const box = h('details', { class: 'rubric-box', open: true }, h('summary', {}, `${head} (${g.items.length})`));
      if (weighted && g.items.length && !sum(g.items)) box.append(h('p', { class: 'muted small' }, 'Nothing here counts yet (no published items with points), so Canvas leaves this group out and scales the other weights up.'));
      box.append(g.items.length ? itemTable(g.items, g) : h('p', { class: 'muted small' }, 'No graded items in this group.'));
      this.pane.append(box);
    }
    if (ungrouped.length) {
      this.pane.append(h('details', { class: 'rubric-box', open: true },
        h('summary', {}, `Not in an assignment group (${ungrouped.length})`), itemTable(ungrouped, null)));
    }
    this.pane.append(h('p', { class: 'muted small' },
      'Points and shares leave out unpublished items and items that do not count. Shares ignore dropped scores and assume every item is graded. Practice quizzes, surveys and ungraded discussions are not listed. '
      + 'Groups, weights and rules are read-only here. Change them in Canvas.'));

    if (scheme) {
      this.pane.append(h('h3', { class: 'section-head' }, `Letter grades: ${scheme.title}`));
      if (scheme.rows && scheme.rows.length) {
        this.pane.append(h('div', { class: 'rubric-wrap' }, h('table', { class: 'grading grading-scheme' },
          h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Grade'), h('th', { scope: 'col', class: 'num' }, 'From'))),
          h('tbody', {}, scheme.rows.map(([name, min]) => h('tr', {}, h('th', { scope: 'row' }, name), h('td', { class: 'num' }, fmtPct(min * 100))))))));
      } else {
        this.pane.append(h('p', { class: 'muted small' }, 'The cut-offs of this scheme are not in the export.'));
      }
    } else {
      this.pane.append(h('p', { class: 'muted small' }, 'Letter grades are not turned on for this course.'));
    }
  }

  // Group settings of an assignment or graded discussion (read-only).
  groupNote(it) {
    const g = it.group;
    const what = it.kind === 'discussion' ? 'group discussion' : 'group assignment';
    const others = g.set ? this.course.items.filter((x) => x !== it && x.group && x.group.set === g.set) : [];
    return h('div', { class: 'note group-note' },
      h('p', {}, h('strong', {}, `This is a ${what}`), g.set ? [' for the group set ', h('strong', {}, `“${g.set}”`), '.'] : '. The export does not name the group set.'),
      it.kind === 'assignment' ? h('p', {}, g.individually ? 'Each student is graded individually.' : 'One grade is given to the whole group.') : null,
      others.length ? h('p', {}, 'Same group set: ', others.map((o, i) => [i ? ', ' : '', this.itemLink(o)])) : null,
      h('p', { class: 'small' }, 'Course exports contain only the group set’s name, not its groups or their members. Group settings are read-only here.'));
  }

  // Below an assignment or graded discussion.
  async renderRubricSection(it) {
    const entry = it.rubricEntry;
    if (!entry) {
      this.pane.append(h('p', { class: 'note note-warn rubric-gap' },
        'This item uses a rubric that is not in this export, so it cannot be shown. Canvas may not reconnect it on import.'));
      return;
    }
    const r = entry.rubric;
    const others = entry.usedBy.filter((x) => x !== it);
    const box = h('details', { class: 'rubric-box' },
      h('summary', {}, `Rubric: ${r.title} (${fmtPoints(r.points)}, read-only)`));
    const warn = this.pointsWarning(r, await this.gradePoints(it));
    if (warn) box.append(warn);
    if (others.length) box.append(h('p', { class: 'muted small' }, 'Also used by: ', others.map((o, i) => [i ? ', ' : '', this.itemLink(o)])));
    box.append(rubricTable(r), h('p', { class: 'muted small' }, 'Rubrics are read-only here. Change them in Canvas.'));
    if (warn) box.open = true;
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
    // The published state also lives in module_meta.xml, which a file revert does not touch.
    if (it.publish && it.publish.current !== it.publish.original) await it.publish.set(this.pkg, it.publish.original);
    this.reopen();
  }

  /* ---- published state ---- */

  publishButton(it) {
    const pub = it.publish.current;
    return h('button', {
      type: 'button', class: 'btn btn-sm pub-switch ' + (pub ? 'pub-on' : 'pub-off'), 'aria-pressed': String(pub),
      title: `${pub ? 'Published. Click to unpublish' : 'Unpublished. Click to publish'}. Changes ${it.publish.paths.join(' and ')}.`,
      onclick: () => this.togglePublish(it),
    }, h('span', { class: 'pub-dot', 'aria-hidden': 'true' }), pub ? 'Published' : 'Unpublished');
  }

  async togglePublish(it) {
    await this.flush();
    const next = !it.publish.current;
    try {
      await it.publish.set(this.pkg, next);
    } catch (e) {
      toast('Could not change the published state: ' + (e.message || e), 'error');
      return;
    }
    if (this.course.items.includes(it)) it.unpublished = !next;
    await this.syncModuleStates();
    this.renderOutline();
    this.refreshMarkers();
    await this.openItem(it);
    toast(`${it.title}: ${next ? 'published' : 'unpublished'}.`, 'ok');
  }

  // Re-reads module and module entry states after a switch, for the navigation.
  async syncModuleStates() {
    if (!this.pkg.has(MODULE_META)) return;
    const states = workflowStates(await this.pkg.readText(MODULE_META));
    const walk = (nodes) => { for (const n of nodes) { n.unpublished = states.get(n.id) === 'unpublished'; walk(n.children); } };
    walk(this.course.modules);
  }

  async showChanges() {
    await this.flush();
    this.current = null;
    this.showTab = null;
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
    if (this.autosave) { await this.autosave.markSaved(); this.refreshSaveState(); }
    toast('Package downloaded. Import it in Canvas via Settings → Import Course Content → Canvas Course Export Package.', 'ok');
  }

  // --- keyboard shortcuts ---

  // Navigation rows that are on screen (not inside a collapsed module), in order.
  visibleEntries() {
    return [...this.root.querySelectorAll('.sidebar [data-key]')].filter((el) => el.getClientRects().length);
  }

  stepItem(dir) {
    const rows = this.visibleEntries();
    if (!rows.length) return;
    const i = rows.findIndex((el) => el.classList.contains('active'));
    const next = rows[i < 0 ? (dir > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, i + dir))];
    const it = this.findByKey(next.dataset.key);
    if (!it || it === this.current) return;
    next.scrollIntoView({ block: 'nearest' });
    this.openItem(it);
  }

  shortcutGroups() {
    return [
      ['Moving around', [
        [[[ALT, '↓']], 'Next item in the navigation'],
        [[[ALT, '↑']], 'Previous item in the navigation'],
        [[['/']], 'Filter by title (Enter opens the first match, Esc clears)'],
        [[[ALT, 'C']], 'Show all changes'],
      ]],
      ['Editing', [
        [[[ALT, '1–4']], 'Visual, HTML, Preview or Changes tab'],
        [[[MOD, 'K']], 'Insert or edit a link (visual editor)'],
        [[[MOD, 'Z']], 'Undo (visual editor)'],
        [[], 'Edits are saved in this browser as you type.'],
      ]],
      ['Package', [
        [[[MOD, 'S']], 'Check and download the package'],
        [[[MOD, 'Shift', 'S']], 'Check the package without downloading'],
        [[['?']], 'Show this list'],
      ]],
    ];
  }

  showShortcuts() { showShortcuts(this.shortcutGroups()); }

  onKey(e) {
    if (!this.pkg || !this.outline || !this.outline.isConnected || shortcutsBlocked(this.root) || e.defaultPrevented) return;
    const k = e.key;
    if (primary(e) && k.toLowerCase() === 's') {
      e.preventDefault();
      if (e.shiftKey) this.check(); else this.download();
      return;
    }
    if (altOnly(e) && !e.shiftKey) {
      if (k === 'ArrowDown' || k === 'ArrowUp') { e.preventDefault(); this.stepItem(k === 'ArrowDown' ? 1 : -1); return; }
      const digit = /^Digit([1-4])$/.exec(e.code);
      if (digit && this.showTab) { e.preventDefault(); this.showTab(TABS[Number(digit[1]) - 1][0]); return; }
      if (e.code === 'KeyC') { e.preventDefault(); this.showChanges(); return; }
    }
    if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (k === '/') { e.preventDefault(); this.search.focus(); this.search.select(); }
    else if (k === '?') { e.preventDefault(); this.showShortcuts(); }
  }
}

// "Group" badge for a navigation row, with the group set in the tooltip.
function groupBadge(group) {
  if (!group) return null;
  return h('span', { class: 'group-badge', title: group.set ? `Group set: ${group.set}` : 'Group assignment' }, 'Group');
}

// Due date (or to-do date) badge for a navigation row: "Sep 17", with the year
// when it is not this year. Past dates are muted.
function dueBadge(due) {
  const d = due && parseCanvasDate(due.at);
  if (!d) return null;
  const now = new Date();
  const short = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
  const long = d.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  return h('span', { class: 'due-badge' + (due.label === 'To do' ? ' due-todo' : '') + (d < now ? ' due-past' : ''), title: `${due.label === 'To do' ? 'To-do date' : 'Due'}: ${long}` }, short);
}

function fmtPct(n) {
  return `${Number.isInteger(n) ? n : +n.toFixed(1)}%`;
}

function fmtPoints(n) {
  if (n === null || n === undefined) return '– pts';
  const v = Number.isInteger(n) ? String(n) : String(+n.toFixed(2));
  return `${v} pt${n === 1 ? '' : 's'}`;
}

// Criteria × ratings, like Canvas shows it. All rubric text goes in as text
// nodes (never as HTML), so nothing in a rubric can run or inject markup.
function rubricTable(r) {
  const rows = r.criteria.map((c) => h('tr', {},
    h('th', { scope: 'row', class: 'rb-crit' },
      h('div', { class: 'rb-desc' }, c.description || '(no description)'),
      c.longDescription ? h('div', { class: 'rb-long' }, c.longDescription) : null,
      c.ignoreForScoring ? h('div', { class: 'muted small' }, 'Not scored') : null),
    h('td', { class: 'rb-ratings' }, h('div', { class: 'rb-rating-row' },
      c.ratings.length ? c.ratings.map((x) => h('div', { class: 'rb-rating' },
        h('div', { class: 'rb-rpts' }, fmtPoints(x.points)),
        h('div', { class: 'rb-desc' }, x.description),
        x.longDescription ? h('div', { class: 'rb-long' }, x.longDescription) : null))
        : h('span', { class: 'muted small' }, 'No ratings'))),
    h('td', { class: 'rb-pts' }, fmtPoints(c.points))));
  return h('div', { class: 'rubric-wrap' }, h('table', { class: 'rubric' },
    h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Criteria'), h('th', { scope: 'col' }, 'Ratings'), h('th', { scope: 'col', class: 'rb-pts' }, 'Pts'))),
    h('tbody', {}, rows),
    h('tfoot', {}, h('tr', {}, h('td', { colspan: '3' }, `Total: ${fmtPoints(r.points)}`)))));
}

// View preferences, kept in this browser. Storage can be unavailable (private mode).
function readPref(name) { try { return localStorage.getItem('canvastool.' + name); } catch { return null; } }
function writePref(name, v) { try { localStorage.setItem('canvastool.' + name, v); } catch { /* ignore */ } }
