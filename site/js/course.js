// Reads the course structure from imsmanifest.xml and describes, for each
// content item, which fields can be edited and exactly which file region each
// field maps to. Every setter goes through splice.js so edits stay surgical.

import { parseXml, childrenByName, firstChildByName, descendantsByName, decodeEntities } from './util.js';
import {
  getHtmlBody, setHtmlBody, getHtmlTitle, setHtmlTitle, hasHtmlBody, getHtmlMeta, setHtmlMeta,
  getXmlChildText, setXmlChildText, hasXmlChild, getXmlChildAttr, setXmlChildAttr,
  getElementChildText, setElementChildText,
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
  module: 'Module',
  rubric: 'Rubric',
  subheader: 'Text header',
  grading: 'Grading',
  other: 'Other',
};

/* ---- rubrics (read-only) ---- */

export const RUBRICS = 'course_settings/rubrics.xml';

// Parses course_settings/rubrics.xml into a Map of identifier -> rubric.
// Rubrics are never written back: the file keeps its exact bytes.
// Every value is plain text (textContent), never HTML.
export function parseRubrics(xml) {
  const out = new Map();
  if (!xml) return out;
  const { doc } = parseXml(xml);
  if (!doc) return out;
  const text = (el, name) => { const c = firstChildByName(el, name); return c ? c.textContent.trim() : ''; };
  const num = (el, name) => { const v = parseFloat(text(el, name)); return Number.isFinite(v) ? v : null; };
  const flag = (el, name) => text(el, name) === 'true';
  for (const r of childrenByName(doc.documentElement, 'rubric')) {
    const id = r.getAttribute('identifier');
    if (!id) continue;
    const criteria = childrenByName(firstChildByName(r, 'criteria'), 'criterion').map((c) => ({
      description: text(c, 'description'),
      longDescription: text(c, 'long_description'),
      points: num(c, 'points'),
      ignoreForScoring: flag(c, 'ignore_for_scoring'),
      ratings: childrenByName(firstChildByName(c, 'ratings'), 'rating').map((x) => ({
        description: text(x, 'description'),
        longDescription: text(x, 'long_description'),
        points: num(x, 'points'),
      })),
    }));
    out.set(id, {
      id,
      title: text(r, 'title') || 'Untitled rubric',
      points: num(r, 'points_possible'),
      hidePoints: flag(r, 'hide_points'),
      hideScoreTotal: flag(r, 'hide_score_total'),
      freeForm: flag(r, 'free_form_criterion_comments'),
      criteria,
    });
  }
  return out;
}

// The rubric an assignment or graded discussion uses. For a discussion it sits
// inside the nested <assignment> element, so a plain search is used.
function rubricRef(xml) {
  const m = xml && /<rubric_identifierref>\s*([^<\s]+)\s*<\/rubric_identifierref>/.exec(xml);
  return m ? m[1] : null;
}

/* ---- grading structure (read-only) ---- */

export const ASSIGNMENT_GROUPS = 'course_settings/assignment_groups.xml';
export const COURSE_SETTINGS = 'course_settings/course_settings.xml';
export const GRADING_STANDARDS = 'course_settings/grading_standards.xml';

// The grading structure: assignment groups with their weights and drop rules,
// whether the weights count (Canvas: "Weight final grade based on assignment
// groups"), and the letter-grade scheme. Items are attached in buildCourse.
// Never written back. Each file is optional; a broken one gives an empty part.
export function parseGrading(groupsXml, settingsXml, standardsXml) {
  const text = (el, name) => { const c = firstChildByName(el, name); return c ? c.textContent.trim() : ''; };
  const num = (s) => { const v = parseFloat(s); return Number.isFinite(v) ? v : null; };
  const groups = [];
  const gdoc = groupsXml ? parseXml(groupsXml).doc : null;
  if (gdoc) {
    for (const g of childrenByName(gdoc.documentElement, 'assignmentGroup')) {
      const rules = { dropLowest: 0, dropHighest: 0, neverDrop: [] };
      for (const r of childrenByName(firstChildByName(g, 'rules'), 'rule')) {
        const type = text(r, 'drop_type');
        if (type === 'drop_lowest') rules.dropLowest = num(text(r, 'drop_count')) || 0;
        else if (type === 'drop_highest') rules.dropHighest = num(text(r, 'drop_count')) || 0;
        else if (type === 'never_drop' && text(r, 'identifierref')) rules.neverDrop.push(text(r, 'identifierref'));
      }
      groups.push({
        id: g.getAttribute('identifier'), title: text(g, 'title') || 'Untitled group',
        position: num(text(g, 'position')), weight: num(text(g, 'group_weight')), ...rules, items: [],
      });
    }
    groups.sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity));
  }
  const sdoc = settingsXml ? parseXml(settingsXml).doc : null;
  const setting = (name) => (sdoc ? text(sdoc.documentElement, name) : '');
  const weighted = setting('group_weighting_scheme') === 'percent';
  // Letter grades: off, Canvas's default scheme (no reference), or a scheme
  // from grading_standards.xml. Its <data> lists [name, lower bound 0–1] pairs.
  let scheme = null;
  if (setting('grading_standard_enabled') === 'true') {
    const ref = setting('grading_standard_identifier_ref');
    scheme = { title: 'Canvas default scheme', rows: null };
    const xdoc = ref && standardsXml ? parseXml(standardsXml).doc : null;
    const std = xdoc && descendantsByName(xdoc.documentElement, 'gradingStandard').find((s) => s.getAttribute('identifier') === ref);
    if (std) {
      let rows = null;
      try {
        const data = JSON.parse(text(std, 'data'));
        if (Array.isArray(data)) rows = data.filter((r) => Array.isArray(r) && r.length >= 2).map(([name, min]) => [String(name), Number(min)]);
      } catch { /* not JSON: show the title only */ }
      scheme = { title: text(std, 'title') || 'Grading scheme', rows };
    } else if (ref) scheme = { title: 'A scheme that is not in this export', rows: null };
  }
  return { weighted, groups, ungrouped: [], scheme };
}

function assignmentGroupRef(xml) {
  const m = xml && /<assignment_group_identifierref>\s*([^<\s]+)\s*<\/assignment_group_identifierref>/.exec(xml);
  return m ? m[1] : null;
}

// Group settings of an assignment or graded discussion: null when it is not a
// group assignment, otherwise { set, individually }. `set` is the name of the
// group set (Canvas: "group category"), or null when the export leaves it out.
// Course exports hold no groups or members (that is student data), only the
// name of the group set. Read-only: the file is never written here.
export function groupSettings(xml) {
  if (!xml) return null;
  const m = /<group_category>([^<]*)<\/group_category>/.exec(xml);
  const set = m ? decodeEntities(m[1]).trim() || null : null;
  if (!set && !/<has_group_category>\s*true\s*<\/has_group_category>/.test(xml)) return null;
  return { set, individually: /<grade_group_students_individually>\s*true\s*</.test(xml) };
}

export function pointsPossible(xml) {
  const m = xml && /<points_possible>\s*([^<\s]+)\s*<\/points_possible>/.exec(xml);
  const v = m ? parseFloat(m[1]) : NaN;
  return Number.isFinite(v) ? v : null;
}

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

// Due date or to-do date of an item: { at, label } or null. `at` is the raw
// Canvas value, see parseCanvasDate. Assignments, quizzes and graded
// discussions have <due_at> (graded discussions inside <assignment>); pages
// and ungraded discussions can have a to-do date instead.
function findDue(xml) {
  if (!xml) return null;
  const due = /<due_at>\s*([^<\s][^<]*?)\s*<\/due_at>/.exec(xml);
  if (due) return { at: due[1], label: 'Due' };
  const todo = /<todo_date>\s*([^<\s][^<]*?)\s*<\/todo_date>/.exec(xml);
  return todo ? { at: todo[1], label: 'To do' } : null;
}

// Canvas writes assignment dates as local wall-clock time ("2026-09-17T17:30:00")
// and page to-do dates in UTC ("2026-09-17 22:00:00 UTC"). Returns a Date or null.
export function parseCanvasDate(s) {
  if (!s) return null;
  const v = s.trim();
  const utc = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)\s*(?:UTC|Z)$/i.exec(v);
  const d = utc ? new Date(`${utc[1]}T${utc[2]}Z`) : new Date(v.replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? null : d;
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

/* ---- modules ---- */

const MANIFEST = 'imsmanifest.xml';
const MODULE_META = 'course_settings/module_meta.xml';
const FILES_META = 'course_settings/files_meta.xml';

// identifier -> workflow_state of every module and module item.
export function workflowStates(xml) {
  const out = new Map();
  const { doc } = parseXml(xml);
  if (!doc) return out;
  for (const tag of ['module', 'item']) {
    for (const el of descendantsByName(doc.documentElement, tag)) {
      const id = el.getAttribute('identifier');
      const st = firstChildByName(el, 'workflow_state');
      if (id && st) out.set(id, st.textContent.trim());
    }
  }
  return out;
}

// Identifiers of files that are locked (unpublished) in files_meta.xml.
function lockedFiles(xml) {
  const out = new Set();
  const { doc } = parseXml(xml);
  if (!doc) return out;
  for (const f of descendantsByName(doc.documentElement, 'file')) {
    const l = firstChildByName(f, 'locked');
    if (l && l.textContent.trim() === 'true' && f.getAttribute('identifier')) out.add(f.getAttribute('identifier'));
  }
  return out;
}

// The name of a module, or the text of a text header inside a module, is
// stored twice: on its <item> in imsmanifest.xml and in
// course_settings/module_meta.xml (which Canvas reads on import), on a
// <module> or an <item>. Both carry the same identifier. Renaming changes only
// those two <title> texts. If either cannot be found, it is shown read-only.
const TITLE_EDITORS = {
  module: { metaEl: 'module', label: 'Module name', noun: 'module', fallback: 'Module',
    scope: 'The items inside the module are not changed.' },
  subheader: { metaEl: 'item', label: 'Header text', noun: 'text header', fallback: 'Text header',
    scope: 'It is only a label in the module; no content is changed.' },
};

async function moduleEditor(pkg, mod, kind = 'module') {
  const cfg = TITLE_EDITORS[kind];
  const hasMeta = pkg.has(MODULE_META);
  const paths = hasMeta ? [MANIFEST, MODULE_META] : [MANIFEST];
  const title = (xml, el) => { try { return getElementChildText(xml, el, mod.id, 'title'); } catch { return null; } };
  let problem = null;
  if (title(await pkg.readText(MANIFEST), 'item') === null) {
    problem = 'Its name in imsmanifest.xml is not stored as plain text.';
  } else if (hasMeta && title(await pkg.readText(MODULE_META), cfg.metaEl) === null) {
    problem = 'It is not listed in course_settings/module_meta.xml under the same identifier, so Canvas could keep the old name.';
  }
  const origManifest = await pkg.readOriginalText(MANIFEST);
  const originalTitle = (origManifest && title(origManifest, 'item')) ?? mod.title;

  const nameField = {
    id: 'title', label: cfg.label, type: 'text', paths,
    get: async (p) => getElementChildText(await p.readText(MANIFEST), 'item', mod.id, 'title') ?? '',
    set: async (p, v) => {
      // Work out both files before writing either, so a failure changes nothing.
      const man = setElementChildText(await p.readText(MANIFEST), 'item', mod.id, 'title', v);
      const meta = hasMeta ? setElementChildText(await p.readText(MODULE_META), cfg.metaEl, mod.id, 'title', v) : null;
      await p.setText(MANIFEST, man);
      if (meta !== null) await p.setText(MODULE_META, meta);
    },
  };
  const it = {
    kind, key: kind + ':' + mod.id, title: mod.title || cfg.fallback, paths,
    fields: problem ? [] : [nameField], body: null,
    // Both files are shared by every module, so "edited" means this title changed.
    isModified: () => it.title !== originalTitle,
    revert: problem ? null : (p) => nameField.set(p, originalTitle),
    note: problem
      ? `This ${cfg.noun} can’t be renamed here. ${problem}`
      : `Renaming changes the ${cfg.noun}’s text in ${hasMeta ? 'imsmanifest.xml and course_settings/module_meta.xml' : 'imsmanifest.xml'}. ${cfg.scope}`,
  };
  return it;
}

/* ---- published state ---- */

// Canvas stores whether something is published in its own file, and again on
// every module entry that points to it (and, for graded quizzes and
// discussions, on the nested <assignment>). The words differ per place. The
// switch reads and writes all of these "parts" together, and is only offered
// when every part already holds a known value: nothing is ever added.
const WORDS = {
  active: ['active', 'unpublished'],          // pages, discussions, modules, module entries
  assignment: ['published', 'unpublished'],   // assignment_settings.xml and nested <assignment>
  available: ['true', 'false'],               // quizzes
};

function stateOf(raw, words) {
  return raw === words[0] ? true : raw === words[1] ? false : null;
}

const htmlMetaPart = (path) => ({
  path, words: WORDS.active,
  read: (x) => getHtmlMeta(x, 'workflow_state'),
  write: (x, v) => setHtmlMeta(x, 'workflow_state', v),
});
const rootChildPart = (path, tag, words) => ({
  path, words,
  read: (x) => getXmlChildText(x, tag),
  write: (x, v) => setXmlChildText(x, tag, v),
});
const elementPart = (path, el, id, words) => ({
  path, words,
  read: (x) => getElementChildText(x, el, id, 'workflow_state'),
  write: (x, v) => setElementChildText(x, el, id, 'workflow_state', v),
});

// The nested <assignment identifier="…"> of a graded quiz or discussion, if any.
function nestedAssignmentPart(path, xml) {
  const m = xml && /<assignment\s+identifier="([^"]+)"/.exec(xml);
  return m ? elementPart(path, 'assignment', m[1], WORDS.assignment) : null;
}

// ref -> identifiers of the module entries (<item>) pointing to it.
function moduleEntries(xml) {
  const out = new Map();
  const { doc } = parseXml(xml);
  if (!doc) return out;
  for (const el of descendantsByName(doc.documentElement, 'item')) {
    const ref = firstChildByName(el, 'identifierref');
    const id = el.getAttribute('identifier');
    if (!ref || !id) continue;
    const r = ref.textContent.trim();
    if (!out.has(r)) out.set(r, []);
    out.get(r).push(id);
  }
  return out;
}

// { paths, original, current, get, set } or null when there is nothing to
// switch, or a part holds a value we do not know (then it stays read-only).
async function publishSwitch(pkg, parts) {
  parts = parts.filter((x) => x && pkg.has(x.path));
  if (!parts.length) return null;
  const read = async (text) => {
    const out = [];
    for (const part of parts) {
      const t = await text(part.path);
      let raw = null;
      try { raw = t === null ? null : part.read(t); } catch { raw = null; }
      out.push(stateOf(raw, part.words));
    }
    return out;
  };
  const now = await read((p) => pkg.readText(p));
  if (now.some((v) => v === null)) return null;
  const orig = await read(async (p) => (await pkg.readOriginalText(p)) ?? (await pkg.readText(p)));
  const sw = {
    paths: [...new Set(parts.map((x) => x.path))],
    original: orig[0] === null ? now[0] : orig[0],
    current: now[0],
    // True when the parts disagree (shown as a warning; setting fixes it).
    mixed: now.some((v) => v !== now[0]),
    async set(p, published) {
      // Work out every file before writing any, so a failure changes nothing.
      const texts = new Map();
      for (const part of parts) {
        const t = texts.has(part.path) ? texts.get(part.path) : await p.readText(part.path);
        texts.set(part.path, part.write(t, part.words[published ? 0 : 1]));
      }
      for (const [path, t] of texts) await p.setText(path, t);
      sw.current = published;
      sw.mixed = false;
    },
  };
  return sw;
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
          due: (() => { const t = getHtmlMeta(html, 'todo_date'); return t ? { at: t, label: 'To do' } : null; })(),
          state: getHtmlMeta(html, 'workflow_state'),
          unpublished: getHtmlMeta(html, 'workflow_state') === 'unpublished',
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
          kind: 'assignment', resourceId: r.id, title: getXmlChildText(xml, 'title') || r.id, due: findDue(xml),
          paths: [htmlPath, settings], state: await safe(async () => getXmlChildText(xml, 'workflow_state')),
          unpublished: await safe(async () => getXmlChildText(xml, 'workflow_state') === 'unpublished', false),
          fields, body: htmlPath ? htmlBody(htmlPath) : null,
          rubricRef: rubricRef(xml), gradedIn: settings, group: groupSettings(xml),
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
          kind: isAnn ? 'announcement' : 'discussion', resourceId: r.id, due: isAnn ? null : findDue(metaXml),
          title: getXmlChildText(topicXml, 'title') || r.id, paths: [topicPath, metaPath],
          fields: [titleField], body: hasXmlChild(topicXml, 'text') ? xmlHtmlBody(topicPath, 'text') : null,
          rubricRef: isAnn ? null : rubricRef(metaXml), gradedIn: metaPath,
          group: isAnn ? null : groupSettings(metaXml),
          unpublished: metaXml ? await safe(async () => getXmlChildText(metaXml, 'workflow_state') === 'unpublished', false) : false,
        });
      } else if (t.startsWith('imsqti')) {
        const metaRes = r.deps.map((d) => res.get(d)).find((d) => d && d.href && /assessment_meta\.xml$/.test(d.href));
        const metaPath = metaRes ? metaRes.href : null;
        const metaXml = metaPath && pkg.has(metaPath) ? await pkg.readText(metaPath) : null;
        const paths = [...r.files, ...(metaRes ? metaRes.files : [])];
        add({
          kind: 'quiz', resourceId: r.id, due: findDue(metaXml), metaPath,
          unpublished: metaXml ? await safe(async () => getXmlChildText(metaXml, 'available') === 'false', false) : false,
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

  // Files: a locked file in files_meta.xml is unpublished (hidden only means
  // "available with a link", which students can still open).
  if (pkg.has(FILES_META)) {
    const locked = await safe(async () => lockedFiles(await pkg.readText(FILES_META)), new Set());
    for (const it of items) if (it.kind === 'file' && locked.has(it.resourceId)) it.unpublished = true;
  }

  // Resolve module items to course items. `unpublished` on a module or module
  // item comes from its <workflow_state> in module_meta.xml.
  const moduleStates = pkg.has(MODULE_META) ? await safe(async () => workflowStates(await pkg.readText(MODULE_META)), new Map()) : new Map();
  const resolve = (nodes) => nodes.map((n) => ({
    ...n, item: n.ref ? byResource.get(n.ref) || null : null,
    unpublished: moduleStates.get(n.id) === 'unpublished',
    children: resolve(n.children),
  }));
  const modules = resolve(manifest.modules);
  // Text headers: module entries that point to no content.
  const subheaders = [];
  const walkSubs = (nodes) => { for (const n of nodes) { if (!n.ref && n.id) subheaders.push(n); walkSubs(n.children); } };
  for (const mod of modules) {
    if (mod.id) mod.edit = await safe(() => moduleEditor(pkg, mod), null);
    walkSubs(mod.children);
  }
  for (const n of subheaders) n.edit = await safe(() => moduleEditor(pkg, n, 'subheader'), null);

  // Publish switches: the item's own file plus every module entry pointing to it.
  const entries = pkg.has(MODULE_META) ? await safe(async () => moduleEntries(await pkg.readText(MODULE_META)), new Map()) : new Map();
  // A module entry in module_meta.xml points to its content by <identifierref>
  // (pages, assignments, quizzes), or shares its identifier with the manifest's
  // module item that does (web links and external tools). Collect both.
  const metaIds = pkg.has(MODULE_META) ? await safe(async () => workflowStates(await pkg.readText(MODULE_META)), new Map()) : new Map();
  const byManifest = new Map();
  const walkRefs = (nodes) => {
    for (const n of nodes) {
      if (n.ref && n.id && metaIds.has(n.id)) { if (!byManifest.has(n.ref)) byManifest.set(n.ref, []); byManifest.get(n.ref).push(n.id); }
      walkRefs(n.children);
    }
  };
  walkRefs(manifest.modules);
  const entryIds = (ref) => [...new Set([...(entries.get(ref) || []), ...(byManifest.get(ref) || [])])];
  const entryParts = (ref) => entryIds(ref).map((id) => elementPart(MODULE_META, 'item', id, WORDS.active));
  for (const it of items) {
    const own = await safe(async () => {
      if (it.kind === 'page') return [htmlMetaPart(it.paths[0])];
      if (it.kind === 'assignment') return [rootChildPart(it.gradedIn, 'workflow_state', WORDS.assignment)];
      if (it.kind === 'discussion' && it.gradedIn) {
        return [rootChildPart(it.gradedIn, 'workflow_state', WORDS.active), nestedAssignmentPart(it.gradedIn, await pkg.readText(it.gradedIn))];
      }
      if (it.kind === 'quiz' && it.metaPath) {
        return [rootChildPart(it.metaPath, 'available', WORDS.available), nestedAssignmentPart(it.metaPath, await pkg.readText(it.metaPath))];
      }
      if (it.kind === 'link' || it.kind === 'lti') return [];
      return null; // syllabus, announcements, files: no switch
    }, null);
    if (!own) continue;
    // Links and external tools have no state of their own: only their module entries.
    if (!own.length && !entryIds(it.resourceId).length) continue;
    it.publish = await safe(() => publishSwitch(pkg, [...own, ...entryParts(it.resourceId)]), null);
    if (it.publish && !own.length) it.unpublished = !it.publish.current;
  }
  for (const mod of modules) {
    if (mod.edit) mod.edit.publish = await safe(() => publishSwitch(pkg, [elementPart(MODULE_META, 'module', mod.id, WORDS.active)]), null);
  }
  for (const n of subheaders) {
    if (n.edit) n.edit.publish = await safe(() => publishSwitch(pkg, [elementPart(MODULE_META, 'item', n.id, WORDS.active)]), null);
  }

  // Lookup helpers for in-content links.
  const pagesBySlug = new Map();
  for (const it of items) if (it.kind === 'page') pagesBySlug.set(it.paths[0].replace(/^wiki_content\//, '').replace(/\.html?$/i, ''), it);
  const byIdentifier = new Map();
  for (const it of items) if (it.resourceId) byIdentifier.set(it.resourceId, it);

  // Rubrics: read-only entries for the Rubrics tab, linked both ways with the
  // items that use them. A broken file or link never stops the course opening.
  const rubricMap = pkg.has(RUBRICS) ? await safe(async () => parseRubrics(await pkg.readText(RUBRICS)), new Map()) : new Map();
  const rubrics = [...rubricMap.values()].map((rubric) => ({
    kind: 'rubric', key: 'rubric:' + rubric.id, title: rubric.title, paths: [], fields: [], body: null, rubric, usedBy: [],
  }));
  const rubricById = new Map(rubrics.map((r) => [r.rubric.id, r]));
  for (const it of items) {
    if (!it.rubricRef) continue;
    it.rubricEntry = rubricById.get(it.rubricRef) || null;
    if (it.rubricEntry) it.rubricEntry.usedBy.push(it);
  }

  // Grading: every graded assignment, discussion and quiz in its assignment group.
  const readOpt = async (p) => (pkg.has(p) ? safe(() => pkg.readText(p), null) : null);
  const grading = await safe(async () => parseGrading(await readOpt(ASSIGNMENT_GROUPS), await readOpt(COURSE_SETTINGS), await readOpt(GRADING_STANDARDS)),
    { weighted: false, groups: [], ungrouped: [], scheme: null });
  const groupById = new Map(grading.groups.map((g) => [g.id, g]));
  for (const it of items) {
    const file = it.kind === 'quiz' ? it.metaPath : it.kind === 'assignment' || it.kind === 'discussion' ? it.gradedIn : null;
    const xml = file && pkg.has(file) ? await safe(() => pkg.readText(file), null) : null;
    if (!xml) continue;
    // Ungraded discussions have no nested <assignment>; practice quizzes and surveys are not graded.
    if (it.kind === 'discussion' && !/<assignment[\s>]/.test(xml)) continue;
    if (it.kind === 'quiz' && /<quiz_type>\s*(practice_quiz|survey)\s*</.test(xml)) continue;
    it.points = pointsPossible(xml);
    it.omitted = /<omit_from_final_grade>\s*true\s*</.test(xml);
    const g = groupById.get(assignmentGroupRef(xml));
    it.assignmentGroup = g || null;
    (g ? g.items : grading.ungrouped).push(it);
  }

  // Module names and text headers that can be renamed, see moduleEditor.
  const titleEdits = [...modules, ...subheaders].map((n) => n.edit).filter(Boolean);

  // A read-only entry for the navigation that opens the grading overview.
  const gradingEntry = grading.groups.length || grading.ungrouped.length || grading.scheme ? {
    kind: 'grading', key: 'grading', title: 'Grading', fields: [], body: null,
    paths: [ASSIGNMENT_GROUPS, COURSE_SETTINGS, GRADING_STANDARDS].filter((p) => pkg.has(p)),
  } : null;

  return { title: manifest.title || pkg.name, manifest, items, modules, byResource, pagesBySlug, byIdentifier, rubrics, titleEdits, grading, gradingEntry };
}

// Friendly label for a path, used in diff and validation lists.
export function describePath(course, path) {
  if (course) {
    for (const it of course.items) {
      if (it.paths.includes(path)) return `${KIND_LABELS[it.kind]}: ${it.title}`;
    }
  }
  if (path === 'imsmanifest.xml') return 'Package manifest';
  if (path === 'course_settings/module_meta.xml') return 'Modules: names, order and items';
  if (path === RUBRICS) return 'Rubrics';
  if (path.startsWith('course_settings/')) return 'Course settings: ' + path.slice(16);
  return path;
}
