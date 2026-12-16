// Shared UI widgets: diff view, validation report, link picker.

import { h, clear } from './dom.js';
import { wordDiff } from '../diff.js';
import { KIND_LABELS, describePath } from '../course.js';
import { pathToFileRef } from './content.js';

const CONTEXT = 3;

function lineEl(cls, sign, text) {
  return h('div', { class: 'dl ' + cls }, h('span', { class: 'dl-sign' }, sign), h('span', { class: 'dl-text' }, text.replace(/\n$/, '')));
}

function wordLines(cls, sign, parts, keep) {
  const el = h('div', { class: 'dl ' + cls }, h('span', { class: 'dl-sign' }, sign));
  const text = h('span', { class: 'dl-text' });
  for (const p of parts) {
    if (p.op === 'eq') text.append(p.text);
    else if (p.op === keep) text.append(h('mark', { class: keep === 'del' ? 'wd-del' : 'wd-ins' }, p.text));
  }
  el.append(text);
  return el;
}

function changeBody(seg) {
  const box = h('div', { class: 'dchange-lines' });
  const delText = seg.del.join('');
  const insText = seg.ins.join('');
  if (seg.del.length && seg.ins.length && delText.length + insText.length < 200000) {
    const parts = wordDiff(delText.replace(/\n$/, ''), insText.replace(/\n$/, ''));
    box.append(wordLines('del', '−', parts, 'del'), wordLines('ins', '+', parts, 'ins'));
  } else {
    for (const l of seg.del) box.append(lineEl('del', '−', l));
    for (const l of seg.ins) box.append(lineEl('ins', '+', l));
  }
  return box;
}

// Renders a lineDiff. If `decision` is given ({get(id), set(id, value)}),
// each change block gets Accept / Reject controls; onDecide(id, value) runs after a click
// (value is undefined when a decision was cleared).
export function renderDiff(ld, { decision, onDecide, notes } = {}) {
  const root = h('div', { class: 'diff' });
  if (!ld.changeCount) { root.append(h('p', { class: 'muted' }, 'No differences.')); return root; }
  const segs = ld.segments;
  segs.forEach((s, i) => {
    if (s.type === 'same') {
      const lines = s.lines;
      const first = i === 0;
      const last = i === segs.length - 1;
      const head = first ? [] : lines.slice(0, CONTEXT);
      const tail = last ? [] : lines.slice(Math.max(head.length, lines.length - CONTEXT));
      const hidden = lines.length - head.length - tail.length;
      for (const l of head) root.append(lineEl('ctx', ' ', l));
      if (hidden > 0) {
        const hiddenLines = lines.slice(head.length, lines.length - tail.length);
        const btn = h('button', { type: 'button', class: 'dl-skip' }, `⋯ ${hidden} unchanged line${hidden === 1 ? '' : 's'}`);
        btn.addEventListener('click', () => {
          const frag = document.createDocumentFragment();
          for (const l of hiddenLines) frag.append(lineEl('ctx', ' ', l));
          btn.replaceWith(frag);
        });
        root.append(btn);
      }
      for (const l of tail) root.append(lineEl('ctx', ' ', l));
    } else {
      const block = h('div', { class: 'dchange', dataset: { id: s.id } });
      if (decision) {
        const state = decision.get(s.id);
        block.classList.add('st-' + (state === true ? 'accepted' : state === false ? 'rejected' : 'pending'));
        const mk = (label, value, cls) => h('button', {
          type: 'button', class: 'btn btn-sm ' + cls, 'aria-pressed': String(state === value),
          onclick: () => { const v = decision.get(s.id) === value ? undefined : value; decision.set(s.id, v); onDecide && onDecide(s.id, v); },
        }, label);
        block.append(h('div', { class: 'dchange-bar' },
          h('span', { class: 'dchange-label' }, `Change ${s.id + 1} of ${ld.changeCount}`),
          notes && notes.get(s.id) ? h('span', { class: 'dchange-note' }, notes.get(s.id).join(' · ')) : null,
          h('span', { class: 'dchange-state' }, state === true ? 'Accepted' : state === false ? 'Rejected' : 'Not decided'),
          mk('Accept', true, 'btn-accept'), mk('Reject', false, 'btn-reject')));
      }
      block.append(changeBody(s));
      root.append(block);
    }
  });
  return root;
}

// Validation report inside a <dialog>. Resolves true if the user proceeds.
export function showValidation(result, { title = 'Package check', actionLabel = 'Download', allowAction = true } = {}) {
  const dlg = document.getElementById('dialog');
  const body = clear(document.getElementById('dialog-body'));
  const { newErrors, newWarnings, preexisting } = result;
  const ok = newErrors.length === 0;
  body.append(h('h2', {}, title));
  body.append(h('p', { class: 'check-summary ' + (ok ? 'ok' : 'bad') },
    ok ? (newWarnings.length ? `No blocking problems. ${newWarnings.length} new warning(s) to look at.` : 'No new problems. The package structure is intact.')
      : `${newErrors.length} problem(s) would likely break the import. Fix them before downloading.`));
  const list = (items, heading, cls) => {
    if (!items.length) return;
    body.append(h('h3', {}, heading));
    body.append(h('ul', { class: 'issues ' + cls }, items.slice(0, 200).map((i) => h('li', {},
      h('span', { class: 'issue-level ' + i.level }, i.level), ' ', h('code', {}, i.path), ' — ', i.message))));
    if (items.length > 200) body.append(h('p', { class: 'muted' }, `…and ${items.length - 200} more.`));
  };
  list(newErrors, 'New errors', 'errors');
  list(newWarnings, 'New warnings', 'warnings');
  if (preexisting.length) {
    const det = h('details', {}, h('summary', {}, `${preexisting.length} issue(s) already present in the original export (not caused by your changes)`));
    body.append(det);
    det.append(h('ul', { class: 'issues pre' }, preexisting.slice(0, 200).map((i) => h('li', {},
      h('span', { class: 'issue-level ' + i.level }, i.level), ' ', h('code', {}, i.path), ' — ', i.message))));
  }
  const actions = clear(document.getElementById('dialog-actions'));
  return new Promise((resolve) => {
    const close = (v) => { dlg.close(); resolve(v); };
    actions.append(h('button', { type: 'button', class: 'btn', onclick: () => close(false) }, allowAction ? 'Cancel' : 'Close'));
    if (allowAction) actions.append(h('button', { type: 'button', class: 'btn btn-primary', disabled: !ok, onclick: () => close(true) }, actionLabel));
    dlg.onclose = () => resolve(false);
    dlg.showModal();
  });
}

// Link picker: free URL or a course item. Resolves the href or null.
export function pickLink(course, current = '') {
  const dlg = document.getElementById('dialog');
  const body = clear(document.getElementById('dialog-body'));
  const urlInput = h('input', { type: 'text', class: 'input', value: current || 'https://', id: 'link-url' });
  const search = h('input', { type: 'search', class: 'input', placeholder: 'Search course content…' });
  const list = h('div', { class: 'link-list', role: 'listbox' });
  const targets = course.items.filter((i) => ['page', 'assignment', 'quiz', 'discussion', 'announcement', 'file'].includes(i.kind));
  const hrefFor = (it) => {
    switch (it.kind) {
      case 'page': return '$WIKI_REFERENCE$/pages/' + it.resourceId;
      case 'assignment': return '$CANVAS_OBJECT_REFERENCE$/assignments/' + it.resourceId;
      case 'quiz': return '$CANVAS_OBJECT_REFERENCE$/quizzes/' + it.resourceId;
      case 'discussion': case 'announcement': return '$CANVAS_OBJECT_REFERENCE$/discussion_topics/' + it.resourceId;
      case 'file': return pathToFileRef(it.paths[0]);
      default: return '';
    }
  };
  const render = () => {
    clear(list);
    const q = search.value.trim().toLowerCase();
    for (const it of targets.filter((t) => !q || t.title.toLowerCase().includes(q)).slice(0, 150)) {
      list.append(h('button', { type: 'button', class: 'link-opt', onclick: () => { urlInput.value = hrefFor(it); urlInput.focus(); } },
        h('span', { class: 'badge kind-' + it.kind }, KIND_LABELS[it.kind]), ' ', it.title));
    }
  };
  search.addEventListener('input', render);
  render();
  body.append(h('h2', {}, 'Link'),
    h('label', { for: 'link-url', class: 'field-label' }, 'Address'), urlInput,
    h('p', { class: 'muted small' }, 'Or link to something in this course (Canvas rewrites these links on import):'),
    search, list);
  const actions = clear(document.getElementById('dialog-actions'));
  return new Promise((resolve) => {
    let done = false;
    const close = (v) => { if (done) return; done = true; dlg.close(); resolve(v); };
    actions.append(
      h('button', { type: 'button', class: 'btn', onclick: () => close(null) }, 'Cancel'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => close(urlInput.value.trim() || null) }, 'Apply'));
    dlg.onclose = () => close(null);
    dlg.showModal();
    urlInput.select();
  });
}

export function confirmDialog(title, message, okLabel = 'OK', cancelLabel = 'Cancel') {
  const dlg = document.getElementById('dialog');
  const body = clear(document.getElementById('dialog-body'));
  body.append(h('h2', {}, title), h('p', {}, message));
  const actions = clear(document.getElementById('dialog-actions'));
  return new Promise((resolve) => {
    let done = false;
    const close = (v) => { if (done) return; done = true; dlg.close(); resolve(v); };
    actions.append(h('button', { type: 'button', class: 'btn', onclick: () => close(false) }, cancelLabel),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => close(true) }, okLabel));
    dlg.onclose = () => close(false);
    dlg.showModal();
  });
}

export { describePath };
