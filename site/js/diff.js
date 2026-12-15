// Myers diff over arrays of tokens, plus helpers to turn a line diff into
// independently accept/reject-able change blocks and merge them back.

import { splitLines } from './util.js';

// Returns ops: [{op:'eq'|'del'|'ins', a:[start,end), b:[start,end)}] covering both arrays.
export function diffArrays(a, b, maxCost = 1e7) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  const core = myers(A, B, maxCost);
  const ops = [];
  const push = (op, a0, a1, b0, b1) => {
    if (a0 === a1 && b0 === b1) return;
    const last = ops[ops.length - 1];
    if (last && last.op === op && last.a[1] === a0 && last.b[1] === b0) { last.a[1] = a1; last.b[1] = b1; return; }
    ops.push({ op, a: [a0, a1], b: [b0, b1] });
  };
  push('eq', 0, pre, 0, pre);
  for (const o of core) push(o.op, o.a[0] + pre, o.a[1] + pre, o.b[0] + pre, o.b[1] + pre);
  push('eq', a.length - suf, a.length, b.length - suf, b.length);
  return ops;
}

function myers(a, b, maxCost) {
  const n = a.length, m = b.length;
  if (n === 0 && m === 0) return [];
  if (n === 0) return [{ op: 'ins', a: [0, 0], b: [0, m] }];
  if (m === 0) return [{ op: 'del', a: [0, n], b: [0, 0] }];
  const max = n + m;
  const off = max;
  const v = new Int32Array(2 * max + 2);
  const trace = [];
  let cost = 0;
  let found = false;
  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice(off - d, off + d + 2));
    cost += 2 * d + 2;
    if (cost > maxCost) break;
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) { found = true; break outer; }
    }
  }
  if (!found) return [{ op: 'del', a: [0, n], b: [0, 0] }, { op: 'ins', a: [n, n], b: [0, m] }];

  // Backtrack.
  const rev = [];
  let x = n, y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const vd = trace[d]; // covers k in [-d, d+1], index k + d
    const get = (k) => vd[k + d];
    const k = x - y;
    let prevK;
    if (d === 0) prevK = 0;
    else prevK = (k === -d || (k !== d && get(k - 1) < get(k + 1))) ? k + 1 : k - 1;
    const prevX = d === 0 ? 0 : get(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) { rev.push({ op: 'eq', a: [x - 1, x], b: [y - 1, y] }); x--; y--; }
    if (d > 0) {
      if (x === prevX) rev.push({ op: 'ins', a: [x, x], b: [prevY, y] });
      else rev.push({ op: 'del', a: [prevX, x], b: [y, y] });
    }
    x = prevX; y = prevY;
  }
  rev.reverse();
  // Merge adjacent same ops.
  const out = [];
  for (const o of rev) {
    const last = out[out.length - 1];
    if (last && last.op === o.op && last.a[1] === o.a[0] && last.b[1] === o.b[0]) { last.a[1] = o.a[1]; last.b[1] = o.b[1]; }
    else out.push({ op: o.op, a: [...o.a], b: [...o.b] });
  }
  return out;
}

// Line-level diff grouped into change blocks.
// Returns { aLines, bLines, segments } where segments alternate between
// {type:'same', lines} and {type:'change', id, del:[lines], ins:[lines], aStart, bStart}.
export function lineDiff(aText, bText) {
  const aLines = splitLines(aText);
  const bLines = splitLines(bText);
  const ops = diffArrays(aLines, bLines);
  const segments = [];
  let id = 0;
  for (let i = 0; i < ops.length; i++) {
    const o = ops[i];
    if (o.op === 'eq') {
      segments.push({ type: 'same', lines: aLines.slice(o.a[0], o.a[1]), aStart: o.a[0], bStart: o.b[0] });
    } else {
      const last = segments[segments.length - 1];
      if (last && last.type === 'change') {
        if (o.op === 'del') last.del.push(...aLines.slice(o.a[0], o.a[1]));
        else last.ins.push(...bLines.slice(o.b[0], o.b[1]));
      } else {
        segments.push({
          type: 'change', id: id++, aStart: o.a[0], bStart: o.b[0],
          del: aLines.slice(o.a[0], o.a[1]), ins: bLines.slice(o.b[0], o.b[1]),
        });
      }
    }
  }
  return { aLines, bLines, segments, changeCount: id };
}

// Rebuild text from a lineDiff, taking the "ins" side for accepted change ids.
export function mergeLineDiff(ld, accepted) {
  let out = '';
  for (const s of ld.segments) {
    if (s.type === 'same') out += s.lines.join('');
    else out += (accepted.has(s.id) ? s.ins : s.del).join('');
  }
  return out;
}

// Word-level diff of two strings for inline highlighting.
export function wordDiff(a, b) {
  const tok = (s) => s.match(/\s+|[A-Za-z0-9À-￿]+|&[#a-z0-9]+;|./gi) || [];
  const A = tok(a), B = tok(b);
  if (A.length * B.length > 4e6) return [{ op: 'del', text: a }, { op: 'ins', text: b }];
  const ops = diffArrays(A, B, 2e6);
  return ops.map((o) => ({ op: o.op, text: (o.op === 'ins' ? B.slice(o.b[0], o.b[1]) : A.slice(o.a[0], o.a[1])).join('') }));
}
