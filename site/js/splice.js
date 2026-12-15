// Surgical text edits on HTML and XML files.
//
// Instead of parsing a file into a DOM and serializing it back (which would
// reformat the whole file), these helpers locate one region of the original
// text and replace only that region. Everything else in the file stays
// byte-identical: XML declaration, namespaces, attribute order, whitespace,
// <meta> tags Canvas relies on, and so on.

import { escapeXmlText, escapeXmlAttr, escapeHtmlText, decodeEntities } from './util.js';

/* ---------------- HTML ---------------- */

function bodyRange(html) {
  const open = /<body\b[^>]*>/i.exec(html);
  if (!open) return null;
  const start = open.index + open[0].length;
  const closeRe = /<\/body\s*>/gi;
  let m, end = -1;
  while ((m = closeRe.exec(html))) if (m.index >= start) end = m.index;
  if (end < 0) return null;
  return { start, end };
}

export function hasHtmlBody(html) {
  return !!bodyRange(html);
}

export function getHtmlBody(html) {
  const r = bodyRange(html);
  return r ? html.slice(r.start, r.end) : html;
}

export function setHtmlBody(html, body) {
  const r = bodyRange(html);
  if (!r) throw new Error('Cannot find <body> in HTML file');
  return html.slice(0, r.start) + body + html.slice(r.end);
}

function titleRange(html) {
  const head = /<head\b[^>]*>([\s\S]*?)<\/head\s*>/i.exec(html);
  const scopeStart = head ? head.index : 0;
  const scope = head ? head[0] : html;
  const m = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(scope);
  if (!m) return null;
  const openLen = m[0].indexOf('>') + 1;
  const start = scopeStart + m.index + openLen;
  return { start, end: start + m[1].length };
}

export function getHtmlTitle(html) {
  const r = titleRange(html);
  return r ? decodeEntities(html.slice(r.start, r.end)) : null;
}

export function setHtmlTitle(html, title) {
  const r = titleRange(html);
  if (!r) throw new Error('Cannot find <title> in HTML file');
  return html.slice(0, r.start) + escapeHtmlText(title) + html.slice(r.end);
}

export function getHtmlMeta(html, name) {
  const re = new RegExp(`<meta\\s+name="${name}"\\s+content="([^"]*)"`, 'i');
  const m = re.exec(html);
  return m ? decodeEntities(m[1]) : null;
}

/* ---------------- XML ---------------- */

const TAG_RE = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;

function localName(qname) {
  const i = qname.indexOf(':');
  return i < 0 ? qname : qname.slice(i + 1);
}

// Finds a direct child of the root element by local name.
// Returns { openStart, openEnd, closeStart, closeEnd, selfClosing, qname, attrs }.
export function findRootChild(xml, name) {
  TAG_RE.lastIndex = 0;
  let depth = 0;
  let m;
  let found = null;
  let foundDepth = -1;
  while ((m = TAG_RE.exec(xml))) {
    if (m[2] === undefined) continue; // comment, PI, CDATA, doctype
    const [whole, slash, qname, attrs, selfSlash] = m;
    if (slash) {
      depth--;
      if (found && depth === foundDepth) {
        found.closeStart = m.index;
        found.closeEnd = m.index + whole.length;
        return found;
      }
    } else if (selfSlash) {
      if (!found && depth === 1 && localName(qname) === name) {
        return { openStart: m.index, openEnd: m.index + whole.length, selfClosing: true, qname, attrs };
      }
    } else {
      if (!found && depth === 1 && localName(qname) === name) {
        found = { openStart: m.index, openEnd: m.index + whole.length, selfClosing: false, qname, attrs };
        foundDepth = depth;
      }
      depth++;
    }
  }
  return null;
}

export function hasXmlChild(xml, name) {
  return !!findRootChild(xml, name);
}

export function getXmlChildText(xml, name) {
  const f = findRootChild(xml, name);
  if (!f) return null;
  if (f.selfClosing) return '';
  const inner = xml.slice(f.openEnd, f.closeStart);
  const cdata = /^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(inner.trim());
  if (cdata) return cdata[1];
  if (/<[A-Za-z_]/.test(inner)) throw new Error(`<${name}> contains child elements and cannot be edited as text`);
  return decodeEntities(inner);
}

export function setXmlChildText(xml, name, value) {
  const f = findRootChild(xml, name);
  if (!f) throw new Error(`Cannot find <${name}> in XML file`);
  const attrs = f.attrs || '';
  if (value === '' || value === null || value === undefined) {
    if (f.selfClosing) return xml;
    // Keep an explicit empty element if it was written that way originally.
    const inner = xml.slice(f.openEnd, f.closeStart);
    if (inner === '') return xml;
    return xml.slice(0, f.openEnd) + xml.slice(f.closeStart);
  }
  const text = escapeXmlText(value);
  if (f.selfClosing) {
    return xml.slice(0, f.openStart) + `<${f.qname}${attrs}>${text}</${f.qname}>` + xml.slice(f.openEnd);
  }
  const inner = xml.slice(f.openEnd, f.closeStart);
  if (/<[A-Za-z_]/.test(inner) && !/^\s*<!\[CDATA\[/.test(inner)) {
    throw new Error(`<${name}> contains child elements and cannot be edited as text`);
  }
  return xml.slice(0, f.openEnd) + text + xml.slice(f.closeStart);
}

export function getXmlChildAttr(xml, name, attr) {
  const f = findRootChild(xml, name);
  if (!f) return null;
  const m = new RegExp(`\\s${attr}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(f.attrs || '');
  if (!m) return null;
  return decodeEntities(m[2] !== undefined ? m[2] : m[3]);
}

export function setXmlChildAttr(xml, name, attr, value) {
  const f = findRootChild(xml, name);
  if (!f) throw new Error(`Cannot find <${name}> in XML file`);
  const re = new RegExp(`(\\s${attr}\\s*=\\s*)("[^"]*"|'[^']*')`);
  const openTag = xml.slice(f.openStart, f.openEnd);
  if (!re.test(openTag)) throw new Error(`<${name}> has no ${attr} attribute`);
  const newTag = openTag.replace(re, (_, pre) => `${pre}"${escapeXmlAttr(value)}"`);
  return xml.slice(0, f.openStart) + newTag + xml.slice(f.openEnd);
}
