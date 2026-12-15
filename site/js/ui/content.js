// Displaying Canvas HTML inside the app: resolves $IMS-CC-FILEBASE$ images to
// files inside the package, neutralizes inline event handlers, and maps
// Canvas internal links back to course items.

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', bmp: 'image/bmp', pdf: 'application/pdf', mp4: 'video/mp4', webm: 'video/webm',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', txt: 'text/plain',
};

export function mimeFor(path) {
  const ext = (path.split('.').pop() || '').toLowerCase();
  return MIME[ext] || 'application/octet-stream';
}

const blobCache = new WeakMap();

export async function blobUrlFor(pkg, path) {
  if (!pkg.has(path)) return null;
  let cache = blobCache.get(pkg);
  if (!cache) { cache = new Map(); blobCache.set(pkg, cache); }
  const key = path + (pkg.isModified(path) ? '#m' : '');
  if (!cache.has(key)) {
    const bytes = await pkg.readBytes(path);
    cache.set(key, URL.createObjectURL(new Blob([bytes], { type: mimeFor(path) })));
  }
  return cache.get(key);
}

export function fileRefToPath(ref) {
  const m = /^\$IMS-CC-FILEBASE\$\/([^?#]*)/.exec(ref || '');
  if (!m) return null;
  try { return 'web_resources/' + decodeURIComponent(m[1]); } catch { return 'web_resources/' + m[1]; }
}

export function pathToFileRef(path) {
  return '$IMS-CC-FILEBASE$/' + path.replace(/^web_resources\//, '').split('/').map(encodeURIComponent).join('/');
}

const SRC_ATTRS = ['src', 'poster', 'data'];

// Mutates a DOM subtree for display. Returns a promise.
export async function prepareForDisplay(root, pkg, { stripScripts = false } = {}) {
  const jobs = [];
  for (const el of root.querySelectorAll('*')) {
    for (const a of Array.from(el.attributes)) {
      if (/^on/i.test(a.name)) {
        el.removeAttribute(a.name);
        el.setAttribute('data-cc-attr-' + a.name, a.value);
      }
    }
    if (stripScripts && el.tagName === 'SCRIPT') { el.remove(); continue; }
    for (const name of SRC_ATTRS) {
      const v = el.getAttribute(name);
      const path = v && fileRefToPath(v);
      if (path) {
        el.setAttribute('data-cc-' + name, v);
        jobs.push(blobUrlFor(pkg, path).then((url) => { if (url) el.setAttribute(name, url); else el.setAttribute(name, ''); }));
      }
    }
  }
  await Promise.all(jobs);
}

// Reverses prepareForDisplay on a (cloned) subtree.
export function restoreFromDisplay(root) {
  for (const el of root.querySelectorAll('*')) {
    for (const a of Array.from(el.attributes)) {
      if (a.name.startsWith('data-cc-attr-')) {
        el.removeAttribute(a.name);
        el.setAttribute(a.name.slice('data-cc-attr-'.length), a.value);
      }
    }
    for (const name of SRC_ATTRS) {
      const orig = el.getAttribute('data-cc-' + name);
      if (orig !== null) {
        el.setAttribute(name, orig);
        el.removeAttribute('data-cc-' + name);
      }
    }
  }
}

export const CONTENT_CSS = `
  html { background: #fff; }
  body { font: 16px/1.5 "Lato", "Helvetica Neue", Arial, sans-serif; color: #2d3b45; margin: 0; padding: 18px 22px; max-width: 980px; }
  img, video, iframe { max-width: 100%; height: auto; }
  table { border-collapse: collapse; }
  td, th { border: 1px solid #c7cdd1; padding: 4px 8px; vertical-align: top; }
  a { color: #0770a3; }
  a[href^="$WIKI_REFERENCE$"], a[href^="$CANVAS_OBJECT_REFERENCE$"], a[href^="$IMS-CC-FILEBASE$"] { text-decoration-style: dashed; }
  pre { white-space: pre-wrap; background: #f5f5f5; padding: 8px; }
  blockquote { border-left: 4px solid #c7cdd1; margin-left: 0; padding-left: 12px; color: #555; }
`;

// Resolves an href from Canvas content to a navigation target.
export function resolveLink(course, href) {
  if (!href) return null;
  let m = /^\$WIKI_REFERENCE\$\/pages\/([^?#]+)/.exec(href);
  if (m) {
    let slug = m[1];
    try { slug = decodeURIComponent(slug); } catch { /* keep */ }
    const it = course && (course.pagesBySlug.get(slug) || course.byIdentifier.get(slug));
    return it ? { item: it } : { missing: `page "${slug}"` };
  }
  m = /^\$CANVAS_OBJECT_REFERENCE\$\/([a-z_]+)\/([A-Za-z0-9]+)/.exec(href);
  if (m) {
    if (m[1] === 'modules') return { info: 'That link opens a module in Canvas.' };
    const it = course && course.byIdentifier.get(m[2]);
    return it ? { item: it } : { missing: `object ${m[2]}` };
  }
  const path = fileRefToPath(href);
  if (path) {
    const it = course && course.items.find((i) => i.kind === 'file' && i.paths[0] === path);
    return it ? { item: it } : { missing: `file "${path}"` };
  }
  if (/^(https?:|mailto:)/i.test(href)) return { external: href };
  return null;
}

// Renders read-only HTML into an iframe. Clicks on links are intercepted.
export async function renderPreview(iframe, bodyHtml, pkg, { course, onNavigate, onMissing } = {}) {
  const doc = new DOMParser().parseFromString(`<!DOCTYPE html><html><head></head><body>${bodyHtml}</body></html>`, 'text/html');
  await prepareForDisplay(doc.body, pkg, { stripScripts: true });
  const srcdoc = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${CONTENT_CSS}</style></head><body>${doc.body.innerHTML}</body></html>`;
  await new Promise((resolve) => {
    iframe.onload = () => resolve();
    iframe.srcdoc = srcdoc;
  });
  const idoc = iframe.contentDocument;
  if (!idoc) return;
  idoc.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    e.preventDefault();
    const target = resolveLink(course, a.getAttribute('href'));
    if (!target) return;
    if (target.item && onNavigate) onNavigate(target.item);
    else if (target.external) window.open(target.external, '_blank', 'noopener');
    else if (target.missing && onMissing) onMissing(target.missing);
    else if (target.info && onMissing) onMissing(null, target.info);
  });
  for (const f of idoc.querySelectorAll('form')) f.addEventListener('submit', (e) => e.preventDefault());
}
