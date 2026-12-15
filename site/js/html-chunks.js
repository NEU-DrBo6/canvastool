// Splits HTML source into top-level node chunks without a DOM, and stitches
// edited content back so that unchanged chunks keep their original source.
// Pure string code; the DOM-dependent normalization is passed in.

import { diffArrays } from './diff.js';

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'textarea', 'title']);
const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<(\/?)([a-zA-Z][\w:-]*)(?:[^>"']|"[^"]*"|'[^']*')*?(\/?)>/g;

// Returns an array of source chunks (concatenation === html) or null when the
// markup relies on implied end tags or is otherwise not cleanly nested.
export function splitTopLevel(html) {
  const chunks = [];
  const stack = [];
  let chunkStart = 0;
  let pos = 0;
  TOKEN.lastIndex = 0;
  let m;
  const closeChunkAt = (end) => { if (end > chunkStart) chunks.push(html.slice(chunkStart, end)); chunkStart = end; };
  while ((m = TOKEN.exec(html))) {
    const start = m.index;
    const end = start + m[0].length;
    if (stack.length === 0 && start > pos) closeChunkAt(start); // text run before this token
    pos = end;
    if (m[2] === undefined) { // comment / doctype / cdata
      if (stack.length === 0) closeChunkAt(end);
      continue;
    }
    const [, slash, rawName, selfSlash] = m;
    const name = rawName.toLowerCase();
    if (slash) {
      if (stack.length === 0 || stack[stack.length - 1] !== name) return null;
      stack.pop();
      if (stack.length === 0) closeChunkAt(end);
    } else if (VOID.has(name) || selfSlash) {
      if (stack.length === 0) closeChunkAt(end);
    } else if (RAW.has(name)) {
      const closeRe = new RegExp(`</${name}\\s*>`, 'gi');
      closeRe.lastIndex = end;
      const c = closeRe.exec(html);
      if (!c) return null;
      pos = c.index + c[0].length;
      TOKEN.lastIndex = pos;
      if (stack.length === 0) closeChunkAt(pos);
    } else {
      stack.push(name);
    }
  }
  if (stack.length) return null;
  if (html.length > chunkStart) chunks.push(html.slice(chunkStart));
  return chunks;
}

// original: original body source. editedParts: serialized top-level nodes of
// the edited DOM. normalize: (sourceChunk) => serialization the DOM would give.
export function stitch(original, editedParts, normalize) {
  const chunks = splitTopLevel(original);
  if (!chunks) return null;
  const norm = chunks.map(normalize);
  const ops = diffArrays(norm, editedParts);
  let out = '';
  for (const o of ops) {
    if (o.op === 'eq') out += chunks.slice(o.a[0], o.a[1]).join('');
    else if (o.op === 'ins') out += editedParts.slice(o.b[0], o.b[1]).join('');
  }
  return out;
}
