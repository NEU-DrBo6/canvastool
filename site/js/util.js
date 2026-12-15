// Small helpers shared by the browser UI and the Node tests.
// Nothing here touches the DOM of the page; XML parsing goes through
// globalThis.DOMParser so tests can inject @xmldom/xmldom.

const TEXT_EXT = /\.(html?|xml|qti|txt|json|css|js|csv|md|svg)$/i;

export function isTextPath(path) {
  return TEXT_EXT.test(path);
}

export function escapeXmlText(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeXmlAttr(s) {
  return escapeXmlText(s).replace(/"/g, '&quot;');
}

// HTML text escaping uses the same rules as XML text.
export const escapeHtmlText = escapeXmlText;

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', hellip: '…', copy: '©',
  reg: '®', trade: '™', bull: '•', middot: '·',
};

export function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch { return m; }
    }
    const v = NAMED[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}

// Returns { doc, error }. error is a string when the text is not well-formed.
export function parseXml(text) {
  try {
    const doc = new globalThis.DOMParser().parseFromString(text, 'application/xml');
    const pe = doc.getElementsByTagName('parsererror');
    if (pe.length) return { doc: null, error: (pe[0].textContent || 'XML parse error').trim().slice(0, 300) };
    if (!doc.documentElement) return { doc: null, error: 'Empty XML document' };
    return { doc, error: null };
  } catch (e) {
    return { doc: null, error: String(e.message || e).slice(0, 300) };
  }
}

// Children of an element with a given local name (namespace-agnostic).
export function childrenByName(el, name) {
  const out = [];
  if (!el) return out;
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && (n.localName || n.nodeName) === name) out.push(n);
  }
  return out;
}

export function firstChildByName(el, name) {
  return childrenByName(el, name)[0] || null;
}

export function descendantsByName(el, name) {
  if (!el) return [];
  return Array.from(el.getElementsByTagNameNS ? el.getElementsByTagNameNS('*', name) : el.getElementsByTagName(name));
}

export function bytesEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function formatBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

// Splits text into lines that keep their terminators, so join('') is lossless.
export function splitLines(text) {
  if (!text) return [];
  return text.match(/[^\n]*\n|[^\n]+$/g) || [];
}
