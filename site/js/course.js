// Reads the course structure from imsmanifest.xml and describes, for each
// content item, which fields can be edited and exactly which file region each
// field maps to. Every setter goes through splice.js so edits stay surgical.

import { parseXml, childrenByName, firstChildByName, descendantsByName, decodeEntities } from './util.js';
import {
  getHtmlBody, setHtmlBody, getHtmlTitle, setHtmlTitle, hasHtmlBody, getHtmlMeta,
  getXmlChildText, setXmlChildText, hasXmlChild, getXmlChildAttr, setXmlChildAttr,
} from './splice.js';

export const KIND_LABELS = {
  syllabus: 'Syllabus',
  page: 'Page',
  assignment: 'Assignment',
  discussion: 'Discussion',
  announcement: 'Announcement',
  quiz: 'Quiz',
  link: 'Web link',
  lti: 'External tool',
  file: 'File',
  other: 'Other',
};

export const KIND_ORDER = ['syllabus', 'page', 'assignment', 'discussion', 'announcement', 'quiz', 'link', 'lti', 'file', 'other'];

function attr(el, name) {
  const v = el.getAttribute(name);
  return v === null || v === '' ? null : v;
}

export function parseManifest(xml) {
  const { doc, error } = parseXml(xml);
  if (error) throw new Error('imsmanifest.xml is not valid XML: ' + error);
  const root = doc.documentElement;
  const resources = new Map();
  for (const r of descendantsByName(root, 'resource')) {
    const id = attr(r, 'identifier');
    if (!id) continue;
    resources.set(id, {
      id,
      type: attr(r, 'type') || '',
      href: attr(r, 'href'),
      intendeduse: attr(r, 'intendeduse'),
      files: childrenByName(r, 'file').map((f) => attr(f, 'href')).filter(Boolean),
      deps: childrenByName(r, 'dependency').map((d) => attr(d, 'identifierref')).filter(Boolean),
    });
  }
  let title = null;
  const lomTitle = descendantsByName(root, 'title').find((t) => t.namespaceURI && /LOM/i.test(t.namespaceURI));
  if (lomTitle) title = lomTitle.textContent.trim();

  const itemIds = new Set(descendantsByName(root, 'item').map((i) => attr(i, 'identifier')).filter(Boolean));
  const modules = [];
  const org = descendantsByName(root, 'organization')[0];
  if (org) {
    const top = firstChildByName(org, 'item');
    const walk = (el, depth) => childrenByName(el, 'item').map((it) => ({
      id: attr(it, 'identifier'),
      ref: attr(it, 'identifierref'),
      title: (firstChildByName(it, 'title') || { textContent: '' }).textContent.trim(),
      depth,
      children: walk(it, depth + 1),
    }));
    if (top) modules.push(...walk(top, 0));
  }
  return { title, resources, modules, itemIds };
}

/* ---- field helpers ---- */

function htmlTitleField(path, label = 'Title') {
  return {
    id: 'title', label, type: 'text', paths: [path],
    get: async (pkg) => getHtmlTitle(await pkg.readText(path)) ?? '',
    set: async (pkg, v) => pkg.setText(path, setHtmlTitle(await pkg.readText(path), v)),
  };
}

function xmlTextField(id, label, type, path, tag, extra = {}) {
  return {
    id, label, type, paths: [path], ...extra,
    get: async (pkg) => getXmlChildText(await pkg.readText(path), tag) ?? '',
    set: async (pkg, v) => pkg.setText(path, setXmlChildText(await pkg.readText(path), tag, v)),
  };
}

// Canvas stores assignment dates as local wall-clock time "YYYY-MM-DDTHH:MM:SS".
function dateField(id, label, path, tag, alsoAllDayDate = false) {
  return {
    id, label, type: 'datetime', paths: [path],
    get: async (pkg) => (getXmlChildText(await pkg.readText(path), tag) || '').slice(0, 16),
    set: async (pkg, v) => {
      let xml = await pkg.readText(path);
      const value = v ? (v.length === 16 ? v + ':00' : v) : '';
      xml = setXmlChildText(xml, tag, value);
      if (alsoAllDayDate && value && hasXmlChild(xml, 'all_day_date') && getXmlChildText(xml, 'all_day_date')) {
        xml = setXmlChildText(xml, 'all_day_date', value.slice(0, 10));
      }
      await pkg.setText(path, xml);
    },
  };
}

function htmlBody(path) {
  return {
    kind: 'html-body', path,
    get: async (pkg) => getHtmlBody(await pkg.readText(path)),
    set: async (pkg, v) => pkg.setText(path, setHtmlBody(await pkg.readText(path), v)),
  };
}

function xmlHtmlBody(path, tag) {
  return {
    kind: 'xml-text', path,
    get: async (pkg) => getXmlChildText(await pkg.readText(path), tag) ?? '',
    set: async (pkg, v) => pkg.setText(path, setXmlChildText(await pkg.readText(path), tag, v)),
  };
}

/* ---- course model ---- */

export async function buildCourse(pkg) {
  const manifest = parseManifest(await pkg.readText('imsmanifest.xml'));
  const items = [];
  const byResource = new Map();
  const add = (item) => {
    item.key = item.kind + ':' + (item.resourceId || item.paths[0]);
    item.paths = item.paths.filter((p) => p && pkg.has(p));
    items.push(item);
    if (item.resourceId) byResource.set(item.resourceId, item);
    return item;
  };
  const res = manifest.resources;
  const safe = async (fn, fallback) => { try { return await fn(); } catch { return fallback; } };

  for (const r of res.values()) {
    const t = r.type;
    try {
      if (r.intendeduse === 'syllabus' && r.href && pkg.has(r.href)) {
        add({ kind: 'syllabus', resourceId: r.id, title: 'Syllabus', paths: [r.href], fields: [], body: htmlBody(r.href) });
      } else if (t === 'webcontent' && r.href && /^wiki_content\/.+\.html?$/i.test(r.href)) {
        const path = pkg.has(r.href) ? r.href : decodeEntities(r.href);
        if (!pkg.has(path)) continue;
        const html = await pkg.readText(path);
        add({
          kind: 'page', resourceId: r.id, title: getHtmlTitle(html) || path, paths: [path],
          identifier: getHtmlMeta(html, 'identifier'),
          state: getHtmlMeta(html, 'workflow_state'),
          fields: [htmlTitleField(path)],
          body: hasHtmlBody(html) ? htmlBody(path) : null,
        });
      } else if (t.startsWith('associatedcontent') && r.files.some((f) => /\/assignment_settings\.xml$/.test(f))) {
        const settings = r.files.find((f) => /\/assignment_settings\.xml$/.test(f));
        const htmlPath = r.files.find((f) => /\.html?$/i.test(f) && pkg.has(f));
        const xml = await pkg.readText(settings);
        const fields = [
          {
            ...xmlTextField('title', 'Title', 'text', settings, 'title'),
            // Keep the "Assignment: …" <title> of the description file in step.
            set: async (p, v) => {
              await p.setText(settings, setXmlChildText(await p.readText(settings), 'title', v));
              if (htmlPath) {
                const h = await p.readText(htmlPath);
                const old = getHtmlTitle(h);
                if (old !== null && /^Assignment: /.test(old)) await p.setText(htmlPath, setHtmlTitle(h, 'Assignment: ' + v));
              }
            },
            paths: [settings, htmlPath].filter(Boolean),
          },
        ];
        if (hasXmlChild(xml, 'points_possible')) fields.push(xmlTextField('points', 'Points', 'number', settings, 'points_possible'));
        if (hasXmlChild(xml, 'due_at')) fields.push(dateField('due', 'Due', settings, 'due_at', true));
        if (hasXmlChild(xml, 'unlock_at')) fields.push(dateField('unlock', 'Available from', settings, 'unlock_at'));
        if (hasXmlChild(xml, 'lock_at')) fields.push(dateField('lock', 'Until', settings, 'lock_at'));
        add({
          kind: 'assignment', resourceId: r.id, title: getXmlChildText(xml, 'title') || r.id,
          paths: [htmlPath, settings], state: await safe(async () => getXmlChildText(xml, 'workflow_state')),
          fields, body: htmlPath ? htmlBody(htmlPath) : null,
          note: htmlPath ? null : 'This assignment has no description file in the export.',
        });
      } else if (t === 'imsdt_xmlv1p1') {
        const topicPath = r.files[0] || r.href;
        if (!topicPath || !pkg.has(topicPath)) continue;
        const metaRes = r.deps.map((d) => res.get(d)).find((d) => d && d.href);
        const metaPath = metaRes ? metaRes.href : null;
        const metaXml = metaPath && pkg.has(metaPath) ? await pkg.readText(metaPath) : null;
        const isAnn = metaXml ? await safe(async () => getXmlChildText(metaXml, 'type') === 'announcement', false) : false;
        const topicXml = await pkg.readText(topicPath);
        const titleField = {
          ...xmlTextField('title', 'Title', 'text', topicPath, 'title'),
          set: async (p, v) => {
            await p.setText(topicPath, setXmlChildText(await p.readText(topicPath), 'title', v));
            if (metaPath && p.has(metaPath)) {
              const mx = await p.readText(metaPath);
              if (hasXmlChild(mx, 'title')) await p.setText(metaPath, setXmlChildText(mx, 'title', v));
            }
          },
          paths: [topicPath, metaPath].filter(Boolean),
        };
        add({
          kind: isAnn ? 'announcement' : 'discussion', resourceId: r.id,
          title: getXmlChildText(topicXml, 'title') || r.id, paths: [topicPath, metaPath],
          fields: [titleField], body: hasXmlChild(topicXml, 'text') ? xmlHtmlBody(topicPath, 'text') : null,
        });
      } else if (t.startsWith('imsqti')) {
        const metaRes = r.deps.map((d) => res.get(d)).find((d) => d && d.href && /assessment_meta\.xml$/.test(d.href));
        const metaPath = metaRes ? metaRes.href : null;
        const metaXml = metaPath && pkg.has(metaPath) ? await pkg.readText(metaPath) : null;
        const paths = [...r.files, ...(metaRes ? metaRes.files : [])];
        add({
          kind: 'quiz', resourceId: r.id,
          title: (metaXml && getXmlChildText(metaXml, 'title')) || r.id, paths,
          fields: [],
          body: metaXml && hasXmlChild(metaXml, 'description') ? xmlHtmlBody(metaPath, 'description') : null,
          note: 'Quiz questions are shown read-only. Only the quiz description can be edited here; the title is stored in several files.',
        });
      } else if (t === 'imswl_xmlv1p1') {
        const path = r.files[0] || r.href;
        if (!path || !pkg.has(path)) continue;
        const xml = await pkg.readText(path);
        add({
          kind: 'link', resourceId: r.id, title: getXmlChildText(xml, 'title') || r.id, paths: [path],
          fields: [
            xmlTextField('title', 'Title', 'text', path, 'title'),
            {
              id: 'url', label: 'URL', type: 'url', paths: [path],
              get: async (p) => getXmlChildAttr(await p.readText(path), 'url', 'href') ?? '',
              set: async (p, v) => p.setText(path, setXmlChildAttr(await p.readText(path), 'url', 'href', v)),
            },
          ],
          body: null,
        });
      } else if (t.startsWith('imsbasiclti')) {
        const path = r.files[0] || r.href;
        if (!path || !pkg.has(path)) continue;
        const xml = await pkg.readText(path);
        const m = /<blti:title>([\s\S]*?)<\/blti:title>/.exec(xml);
        add({ kind: 'lti', resourceId: r.id, title: m ? decodeEntities(m[1]) : r.id, paths: [path], fields: [], body: null, note: 'External tool links are read-only.' });
      }
    } catch (e) {
      console.warn('Could not read resource', r.id, e);
    }
  }

  // Files: everything in web_resources.
  for (const r of res.values()) {
    if (r.type !== 'webcontent' || byResource.has(r.id)) continue;
    const path = r.href && (pkg.has(r.href) ? r.href : decodeEntities(r.href));
    if (path && path.startsWith('web_resources/') && pkg.has(path)) {
      add({ kind: 'file', resourceId: r.id, title: path.slice('web_resources/'.length), paths: [path], fields: [], body: null });
    }
  }

  // Resolve module items to course items.
  const resolve = (nodes) => nodes.map((n) => ({ ...n, item: n.ref ? byResource.get(n.ref) || null : null, children: resolve(n.children) }));
  const modules = resolve(manifest.modules);

  // Lookup helpers for in-content links.
  const pagesBySlug = new Map();
  for (const it of items) if (it.kind === 'page') pagesBySlug.set(it.paths[0].replace(/^wiki_content\//, '').replace(/\.html?$/i, ''), it);
  const byIdentifier = new Map();
  for (const it of items) if (it.resourceId) byIdentifier.set(it.resourceId, it);

  return { title: manifest.title || pkg.name, manifest, items, modules, byResource, pagesBySlug, byIdentifier };
}

// Friendly label for a path, used in diff and validation lists.
export function describePath(course, path) {
  if (course) {
    for (const it of course.items) {
      if (it.paths.includes(path)) return `${KIND_LABELS[it.kind]}: ${it.title}`;
    }
  }
  if (path === 'imsmanifest.xml') return 'Package manifest';
  if (path.startsWith('course_settings/')) return 'Course settings: ' + path.slice(16);
  return path;
}
