// Checks that a package is still something Canvas will import.
//
// Real exports are rarely perfect (for example, the manifest can name a file
// with characters Canvas replaced when it wrote the zip). So the checks run on
// the original archive too, and only problems that are *new* in the edited
// version count against it. Pre-existing ones are listed for information.

import { parseXml, isTextPath, decodeEntities, firstChildByName, descendantsByName } from './util.js';
import { parseManifest } from './course.js';
import { hasHtmlBody, getXmlChildText, hasXmlChild, getHtmlMeta } from './splice.js';

const NUM_RE = /^-?\d+(\.\d+)?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;

function issue(level, path, message) {
  return { level, path, message, key: `${level}|${path}|${message}` };
}

function decodeUrlPath(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

export async function validatePackage(pkg) {
  const issues = [];
  const paths = pkg.paths;
  const pathSet = new Set(paths);
  const changed = new Set(pkg.changedPaths().filter((p) => pathSet.has(p)));

  // 1. Manifest.
  if (!pkg.has('imsmanifest.xml')) {
    issues.push(issue('error', 'imsmanifest.xml', 'imsmanifest.xml is missing. Canvas cannot import the package without it.'));
    return issues;
  }
  let manifest = null;
  try {
    manifest = parseManifest(await pkg.readText('imsmanifest.xml'));
  } catch (e) {
    issues.push(issue('error', 'imsmanifest.xml', e.message));
  }

  // 2. Well-formed XML for every changed XML file.
  for (const p of changed) {
    if (!/\.(xml|qti)$/i.test(p)) continue;
    const text = await pkg.readText(p);
    const { error } = parseXml(text);
    if (error) issues.push(issue('error', p, 'Not well-formed XML: ' + error));
  }

  // 3. Manifest references and identifiers.
  const exists = (href) => pathSet.has(href) || pathSet.has(decodeEntities(href));
  if (manifest) {
    const ids = new Map();
    const referenced = new Set(['imsmanifest.xml']);
    for (const r of manifest.resources.values()) {
      ids.set(r.id, (ids.get(r.id) || 0) + 1);
      for (const href of [r.href, ...r.files]) {
        if (!href || /^[a-z]+:\/\//i.test(href)) continue;
        referenced.add(href);
        if (!exists(href)) issues.push(issue('error', 'imsmanifest.xml', `The manifest lists "${href}" but the file is not in the package.`));
      }
      for (const d of r.deps) {
        if (!manifest.resources.has(d)) issues.push(issue('error', 'imsmanifest.xml', `Resource ${r.id} depends on ${d}, which does not exist.`));
      }
    }
    for (const [id, n] of ids) if (n > 1) issues.push(issue('error', 'imsmanifest.xml', `Resource identifier ${id} is used ${n} times.`));
    for (const p of paths) {
      if (!referenced.has(p)) issues.push(issue('warning', p, 'File is in the package but not listed in the manifest; Canvas may ignore it.'));
    }
    const walk = (nodes) => {
      for (const n of nodes) {
        if (n.ref && !manifest.resources.has(n.ref)) issues.push(issue('error', 'imsmanifest.xml', `Module item "${n.title}" points to missing resource ${n.ref}.`));
        walk(n.children);
      }
    };
    walk(manifest.modules);
  }

  // 4. Content checks on HTML (pages, assignment descriptions, syllabus) and discussion text.
  const pageSlugs = new Set(paths.filter((p) => p.startsWith('wiki_content/')).map((p) => p.slice(13).replace(/\.html?$/i, '')));
  const resourceIds = new Set(manifest ? [...manifest.resources.keys(), ...manifest.itemIds] : []);
  if (manifest) {
    // Canvas links pages either by slug or by the page's resource identifier.
    for (const r of manifest.resources.values()) if (r.href && r.href.startsWith('wiki_content/') && exists(r.href)) pageSlugs.add(r.id);
  }
  const checkContent = (p, html, isDocument) => {
    if (isDocument && !hasHtmlBody(html)) issues.push(issue('error', p, 'HTML file has no <body> element.'));
    if (/\b(src|href)\s*=\s*["']blob:/i.test(html)) issues.push(issue('error', p, 'Content contains a temporary blob: link from the editor.'));
    if (/<script\b/i.test(html)) issues.push(issue('warning', p, 'Content contains <script>; Canvas will strip it on import.'));
    if (html.includes('�')) issues.push(issue('warning', p, 'Content contains the � replacement character (possible encoding damage).'));
    for (const m of html.matchAll(/\$IMS-CC-FILEBASE\$\/([^"'?#\s<>]+)/g)) {
      const target = 'web_resources/' + decodeUrlPath(decodeEntities(m[1]));
      if (!pathSet.has(target)) issues.push(issue('warning', p, `Links to file "${decodeUrlPath(m[1])}", which is not in the package.`));
    }
    for (const m of html.matchAll(/\$WIKI_REFERENCE\$\/pages\/([^"'?#\s<>]+)/g)) {
      const slug = decodeUrlPath(decodeEntities(m[1]));
      if (!pageSlugs.has(slug)) issues.push(issue('warning', p, `Links to page "${slug}", which is not in the package.`));
    }
    for (const m of html.matchAll(/\$CANVAS_OBJECT_REFERENCE\$\/[a-z_]+\/([A-Za-z0-9]+)/g)) {
      if (!resourceIds.has(m[1])) issues.push(issue('warning', p, `Links to course object ${m[1]}, which is not in the package.`));
    }
  };
  for (const p of paths) {
    if (/\.html?$/i.test(p) && !p.startsWith('web_resources/')) {
      checkContent(p, await pkg.readText(p), true);
    } else if (changed.has(p) && /\.xml$/i.test(p)) {
      const xml = await pkg.readText(p);
      for (const tag of ['text', 'description']) {
        if (hasXmlChild(xml, tag)) {
          try { checkContent(p, getXmlChildText(xml, tag) || '', false); } catch { /* not text */ }
        }
      }
    }
  }

  // 5. Field formats in changed Canvas settings files.
  for (const p of changed) {
    if (!/assignment_settings\.xml$|assessment_meta\.xml$/.test(p)) continue;
    const xml = await pkg.readText(p);
    if (parseXml(xml).error) continue;
    try {
      const pts = getXmlChildText(xml, 'points_possible');
      if (pts && !NUM_RE.test(pts.trim())) issues.push(issue('error', p, `Points "${pts}" is not a number.`));
      for (const tag of ['due_at', 'unlock_at', 'lock_at']) {
        const v = getXmlChildText(xml, tag);
        if (v && !DATE_RE.test(v)) issues.push(issue('error', p, `Date ${tag} "${v}" is not in YYYY-MM-DDTHH:MM:SS format.`));
      }
    } catch { /* ignore */ }
  }

  // 6. Text files must stay text.
  for (const p of changed) {
    if (isTextPath(p) && pkg.overrides.get(p) instanceof Uint8Array) {
      try { new TextDecoder('utf-8', { fatal: true }).decode(pkg.overrides.get(p)); } catch {
        issues.push(issue('warning', p, 'File is not valid UTF-8 text.'));
      }
    }
  }

  // 7. Published state: a module entry should agree with the content it
  // points to (pages, assignments and quizzes store their own state too).
  if (pkg.has('course_settings/module_meta.xml')) {
    const published = new Map(); // identifier -> true | false
    for (const p of paths) {
      try {
        if (/^wiki_content\/.+\.html?$/i.test(p)) {
          const html = await pkg.readText(p);
          const id = getHtmlMeta(html, 'identifier');
          const st = getHtmlMeta(html, 'workflow_state');
          if (id && st) published.set(id, st !== 'unpublished');
        } else if (/assignment_settings\.xml$|assessment_meta\.xml$/.test(p)) {
          const xml = await pkg.readText(p);
          const id = (/^\s*(?:<\?[\s\S]*?\?>\s*)?<\w+\s+identifier="([^"]+)"/.exec(xml) || [])[1];
          const st = /assessment_meta/.test(p) ? getXmlChildText(xml, 'available') : getXmlChildText(xml, 'workflow_state');
          if (id && st) published.set(id, st !== 'unpublished' && st !== 'false');
        }
      } catch { /* not readable: other checks report it */ }
    }
    const { doc } = parseXml(await pkg.readText('course_settings/module_meta.xml'));
    if (doc) {
      for (const el of descendantsByName(doc.documentElement, 'item')) {
        const ref = firstChildByName(el, 'identifierref');
        const st = firstChildByName(el, 'workflow_state');
        if (!ref || !st || !published.has(ref.textContent.trim())) continue;
        const entryPub = st.textContent.trim() !== 'unpublished';
        if (entryPub === published.get(ref.textContent.trim())) continue;
        const title = (firstChildByName(el, 'title') || { textContent: '' }).textContent.trim();
        issues.push(issue('warning', 'course_settings/module_meta.xml',
          `Module entry “${title}” is ${entryPub ? 'published' : 'unpublished'}, but the content it points to is ${entryPub ? 'unpublished' : 'published'}.`));
      }
    }
  }

  return issues;
}

// Validates the edited package against its original. Returns
// { issues, newErrors, newWarnings, preexisting }.
export async function validateAgainstOriginal(pkg) {
  if (!pkg.baselineIssues) {
    const base = pkg.clone();
    base.overrides.clear();
    pkg.baselineIssues = await validatePackage(base);
  }
  const baseKeys = new Set(pkg.baselineIssues.map((i) => i.key));
  const issues = await validatePackage(pkg);
  for (const i of issues) i.isNew = !baseKeys.has(i.key);
  return {
    issues,
    newErrors: issues.filter((i) => i.isNew && i.level === 'error'),
    newWarnings: issues.filter((i) => i.isNew && i.level === 'warning'),
    preexisting: issues.filter((i) => !i.isNew),
  };
}
