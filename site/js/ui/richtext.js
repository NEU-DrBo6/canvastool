// A small WYSIWYG editor for Canvas page bodies, built on contentEditable.
//
// getHtml() does not simply return innerHTML. It compares the edited
// top-level blocks with the original source and keeps the original text for
// every block the user did not touch (see html-chunks.js).

import { h } from './dom.js';
import { prepareForDisplay, restoreFromDisplay, CONTENT_CSS } from './content.js';
import { stitch } from '../html-chunks.js';

function serializeNode(node) {
  const t = document.createElement('template');
  t.content.append(node.cloneNode(true));
  return t.innerHTML;
}

function normalizeChunk(chunk) {
  const t = document.createElement('template');
  t.innerHTML = chunk;
  return t.innerHTML;
}

// Browsers insert <b>/<i>; Canvas content uses <strong>/<em>.
function tidy(root) {
  const doc = root.ownerDocument;
  for (const [from, to] of [['b', 'strong'], ['i', 'em']]) {
    for (const el of Array.from(root.querySelectorAll(from))) {
      if (el.attributes.length) continue;
      const n = doc.createElement(to);
      while (el.firstChild) n.append(el.firstChild);
      el.replaceWith(n);
    }
  }
}

const BUTTONS = [
  { cmd: 'undo', label: '↶', title: 'Undo' },
  { cmd: 'redo', label: '↷', title: 'Redo' },
  null,
  { cmd: 'formatBlock', arg: 'p', label: 'P', title: 'Paragraph' },
  { cmd: 'formatBlock', arg: 'h2', label: 'H2', title: 'Heading 2' },
  { cmd: 'formatBlock', arg: 'h3', label: 'H3', title: 'Heading 3' },
  { cmd: 'formatBlock', arg: 'h4', label: 'H4', title: 'Heading 4' },
  null,
  { cmd: 'bold', label: 'B', title: 'Bold', cls: 'b' },
  { cmd: 'italic', label: 'I', title: 'Italic', cls: 'i' },
  { cmd: 'underline', label: 'U', title: 'Underline', cls: 'u' },
  { cmd: 'strikeThrough', label: 'S', title: 'Strikethrough', cls: 's' },
  null,
  { cmd: 'insertUnorderedList', label: '• List', title: 'Bulleted list' },
  { cmd: 'insertOrderedList', label: '1. List', title: 'Numbered list' },
  { cmd: 'outdent', label: '⇤', title: 'Outdent' },
  { cmd: 'indent', label: '⇥', title: 'Indent' },
  null,
  { cmd: 'link', label: 'Link', title: 'Insert or edit link' },
  { cmd: 'unlink', label: 'Unlink', title: 'Remove link' },
  { cmd: 'removeFormat', label: 'Clear', title: 'Clear inline formatting' },
];

export class VisualEditor {
  constructor(container, { pkg, onChange, pickLink, onKey }) {
    this.pkg = pkg;
    this.onKey = onKey; // app shortcuts: keys typed in the iframe do not reach the page
    this.onChange = onChange;
    this.pickLink = pickLink;
    this.original = '';
    this.dirty = false;
    this.toolbar = h('div', { class: 'rt-toolbar', role: 'toolbar', 'aria-label': 'Formatting' },
      BUTTONS.map((b) => b ? h('button', {
        type: 'button', class: 'rt-btn ' + (b.cls || ''), title: b.title, 'aria-label': b.title,
        onmousedown: (e) => e.preventDefault(),
        onclick: () => this.exec(b),
      }, b.label) : h('span', { class: 'rt-sep' })));
    this.iframe = h('iframe', { class: 'rt-frame', title: 'Visual editor' });
    container.append(this.toolbar, this.iframe);
  }

  get doc() { return this.iframe.contentDocument; }

  async load(bodyHtml) {
    this.original = bodyHtml;
    this.dirty = false;
    const parsed = new DOMParser().parseFromString(`<!DOCTYPE html><html><body>${bodyHtml}</body></html>`, 'text/html');
    await prepareForDisplay(parsed.body, this.pkg);
    await new Promise((resolve) => {
      this.iframe.onload = () => resolve();
      this.iframe.srcdoc = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${CONTENT_CSS}
        body { min-height: 60vh; outline: none; } img { cursor: default; }</style></head><body contenteditable="true"></body></html>`;
    });
    const doc = this.doc;
    doc.body.innerHTML = parsed.body.innerHTML;
    try { doc.execCommand('styleWithCSS', false, false); } catch { /* ignore */ }
    try { doc.execCommand('defaultParagraphSeparator', false, 'p'); } catch { /* ignore */ }
    doc.addEventListener('input', () => { this.dirty = true; this.onChange && this.onChange(); });
    // Paste as plain text: pasted rich text (Word, Google Docs) carries styles Canvas does not want.
    doc.addEventListener('paste', (e) => {
      const text = e.clipboardData && e.clipboardData.getData('text/plain');
      if (text === undefined || text === null) return;
      e.preventDefault();
      doc.execCommand('insertText', false, text);
    });
    doc.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('a')) e.preventDefault(); });
    doc.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); this.exec({ cmd: 'link' }); return; }
      if (this.onKey) this.onKey(e);
    });
  }

  async exec(b) {
    const doc = this.doc;
    if (!doc) return;
    if (b.cmd === 'link') {
      const sel = doc.getSelection();
      const anchor = sel && sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement)?.closest('a');
      const range = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
      const href = await this.pickLink(anchor ? anchor.getAttribute('href') : '');
      if (href === null) return;
      this.iframe.focus();
      if (range) { sel.removeAllRanges(); sel.addRange(range); }
      if (anchor) anchor.setAttribute('href', href);
      else if (range && !range.collapsed) doc.execCommand('createLink', false, href);
      else doc.execCommand('insertHTML', false, `<a href="${href.replace(/"/g, '&quot;')}">${href.replace(/</g, '&lt;')}</a>`);
    } else {
      doc.execCommand(b.cmd, false, b.arg ? `<${b.arg}>` : null);
    }
    this.dirty = true;
    this.onChange && this.onChange();
  }

  // Returns the edited body HTML, keeping original source for unchanged blocks.
  getHtml() {
    if (!this.dirty || !this.doc) return this.original;
    const clone = this.doc.body.cloneNode(true);
    restoreFromDisplay(clone);
    tidy(clone);
    const parts = Array.from(clone.childNodes).map(serializeNode);
    const stitched = stitch(this.original, parts, normalizeChunk);
    return stitched !== null ? stitched : parts.join('');
  }
}
