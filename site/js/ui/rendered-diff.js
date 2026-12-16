// Highlights differences between two rendered HTML documents (the side by side
// view in Compare). Both documents are reduced to a list of "leaf blocks"
// (paragraphs, list items, headings, cells, images…), the lists are diffed,
// and blocks are marked as removed (A), added (B) or changed (both). Inside a
// changed block the words that differ are marked too.

import { diffArrays, wordDiff } from '../diff.js';

const BLOCK = new Set(['ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'CAPTION', 'DD', 'DETAILS', 'DIV', 'DL', 'DT', 'FIELDSET',
  'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P',
  'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL']);
const MEDIA = new Set(['IMG', 'IFRAME', 'VIDEO', 'AUDIO', 'OBJECT', 'EMBED']);

export const HIGHLIGHT_CSS = `
  .cc-del { background: #fde8e6; box-shadow: 0 0 0 3px #f5b5ae; }
  .cc-ins { background: #e3f5e9; box-shadow: 0 0 0 3px #a8dfb9; }
  .cc-chg { background: #fff8e6; box-shadow: 0 0 0 3px #f0d9a6; }
  mark.cc-wd-del { background: #f5b5ae; color: inherit; text-decoration: line-through; text-decoration-color: #b4231880; }
  mark.cc-wd-ins { background: #a8dfb9; color: inherit; }
  .cc-focus { box-shadow: 0 0 0 3px #0b6bcb !important; }
  img.cc-del, img.cc-ins, img.cc-chg { outline: 3px solid currentColor; }
  img.cc-del { color: #e0675c; } img.cc-ins { color: #3fa66a; } img.cc-chg { color: #e0a100; }
  body.cc-off .cc-del, body.cc-off .cc-ins, body.cc-off .cc-chg { background: none; box-shadow: none; outline: none; }
  body.cc-off mark.cc-wd-del, body.cc-off mark.cc-wd-ins { background: none; text-decoration: none; }
`;

function hasBlockDescendant(el) {
  for (const d of el.querySelectorAll('*')) if (BLOCK.has(d.tagName)) return true;
  return false;
}

function leafBlocks(root) {
  const out = [];
  const walk = (el) => {
    for (const c of el.children) {
      if (BLOCK.has(c.tagName)) {
        if (hasBlockDescendant(c)) walk(c); else out.push(c);
      } else if (MEDIA.has(c.tagName)) out.push(c);
      else if (c.querySelector && hasBlockDescendant(c)) walk(c); // inline wrapper around blocks
      else if ((c.textContent || '').trim() || c.querySelector('img,iframe,video,audio')) out.push(c);
    }
  };
  walk(root);
  return out;
}

// What makes two blocks "the same": tag, visible text, and the targets of links and media.
function blockKey(el) {
  const refs = [];
  const add = (n) => {
    for (const a of ['href', 'data-cc-src', 'src', 'data-cc-data', 'data']) {
      const v = n.getAttribute && n.getAttribute(a);
      if (v && !v.startsWith('blob:')) { refs.push(v); break; }
    }
  };
  add(el);
  for (const n of el.querySelectorAll('a[href],img,iframe,video,audio,object,embed,source')) add(n);
  return el.tagName + '|' + (el.textContent || '').replace(/\s+/g, ' ').trim() + '|' + refs.join(' ');
}

// Wraps the character ranges [start, end) of el's text in <mark class=cls>.
function markRanges(el, ranges, cls) {
  if (!ranges.length) return;
  const doc = el.ownerDocument;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  let offset = 0;
  for (const node of nodes) {
    const text = node.data;
    const ns = offset, ne = offset + text.length;
    offset = ne;
    const hits = ranges.filter(([s, e]) => e > ns && s < ne);
    if (!hits.length) continue;
    const frag = doc.createDocumentFragment();
    let pos = 0;
    for (const [s, e] of hits) {
      const a = Math.max(s, ns) - ns, b = Math.min(e, ne) - ns;
      if (a > pos) frag.append(text.slice(pos, a));
      const m = doc.createElement('mark');
      m.className = cls;
      m.textContent = text.slice(a, b);
      frag.append(m);
      pos = b;
    }
    if (pos < text.length) frag.append(text.slice(pos));
    node.replaceWith(frag);
  }
}

function markWords(elA, elB) {
  const a = elA.textContent || '', b = elB.textContent || '';
  if (a === b) return;
  const parts = wordDiff(a, b);
  const ra = [], rb = [];
  let pa = 0, pb = 0;
  for (const p of parts) {
    const n = p.text.length;
    if (p.op === 'eq') { pa += n; pb += n; } else if (p.op === 'del') { if (p.text.trim()) ra.push([pa, pa + n]); pa += n; } else { if (p.text.trim()) rb.push([pb, pb + n]); pb += n; }
  }
  markRanges(elA, ra, 'cc-wd-del');
  markRanges(elB, rb, 'cc-wd-ins');
}

// Marks the differences in two rendered documents. Returns the list of
// changes, each { a: Element[], b: Element[], anchorA, anchorB }; an anchor is
// where the change sits on a side that has no element for it.
export function highlightRenderedDiff(docA, docB) {
  for (const d of [docA, docB]) d.head.append(Object.assign(d.createElement('style'), { textContent: HIGHLIGHT_CSS }));
  const A = leafBlocks(docA.body), B = leafBlocks(docB.body);
  const ops = diffArrays(A.map(blockKey), B.map(blockKey));
  const changes = [];
  let lastA = null, lastB = null;
  for (let i = 0; i < ops.length; i++) {
    const o = ops[i];
    if (o.op === 'eq') { lastA = A[o.a[1] - 1] || lastA; lastB = B[o.b[1] - 1] || lastB; continue; }
    // A deletion followed by an insertion is one change: pair the blocks up.
    const del = o.op === 'del' ? o : null;
    const ins = o.op === 'ins' ? o : (ops[i + 1] && ops[i + 1].op === 'ins' ? ops[++i] : null);
    const as = del ? A.slice(del.a[0], del.a[1]) : [];
    const bs = ins ? B.slice(ins.b[0], ins.b[1]) : [];
    const paired = Math.min(as.length, bs.length);
    for (let k = 0; k < paired; k++) {
      as[k].classList.add('cc-chg');
      bs[k].classList.add('cc-chg');
      markWords(as[k], bs[k]);
    }
    for (const el of as.slice(paired)) el.classList.add('cc-del');
    for (const el of bs.slice(paired)) el.classList.add('cc-ins');
    changes.push({ a: as, b: bs, anchorA: lastA, anchorB: lastB });
    if (as.length) lastA = as[as.length - 1];
    if (bs.length) lastB = bs[bs.length - 1];
  }
  return changes;
}

export function setHighlight(doc, on) {
  if (doc && doc.body) doc.body.classList.toggle('cc-off', !on);
}

// Scrolls a frame so the element sits a little below the top.
export function scrollFrameTo(doc, el) {
  const win = doc && doc.defaultView;
  if (!win) return;
  const top = el ? el.getBoundingClientRect().top + win.scrollY - 60 : 0;
  win.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
}
