import { JSZip } from './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { CanvasPackage } from '../site/js/package.js';
import { buildCourse, parseCanvasDate } from '../site/js/course.js';
import { validateAgainstOriginal } from '../site/js/validate.js';
import { comparePackages, MergeState, structureChanges } from '../site/js/compare.js';

const MANIFEST = `<?xml version="1.0" encoding="UTF-8"?>
<manifest identifier="gm" xmlns="http://www.imsglobal.org/xsd/imsccv1p1/imscp_v1p1">
  <metadata><schema>IMS Common Cartridge</schema></metadata>
  <organizations>
    <organization identifier="org_1" structure="rooted-hierarchy">
      <item identifier="LearningModules">
        <item identifier="gmod"><title>Week 1</title>
          <item identifier="gi1" identifierref="gpage"><title>Welcome</title></item>
          <item identifier="gi2" identifierref="gasg"><title>Essay</title></item>
        </item>
      </item>
    </organization>
  </organizations>
  <resources>
    <resource identifier="gpage" type="webcontent" href="wiki_content/welcome.html"><file href="wiki_content/welcome.html"/></resource>
    <resource identifier="gasg" type="associatedcontent/imscc_xmlv1p1/learning-application-resource" href="gasg/essay.html">
      <file href="gasg/essay.html"/><file href="gasg/assignment_settings.xml"/>
    </resource>
    <resource identifier="gimg" type="webcontent" href="web_resources/pic.png"><file href="web_resources/pic.png"/></resource>
  </resources>
</manifest>
`;

const PAGE = `<html>
<head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8"/>
<title>Welcome</title>
<meta name="identifier" content="gpage"/>
</head>
<body>
<p>Hello class.</p>
<p><img src="$IMS-CC-FILEBASE$/pic.png" alt="pic"></p>
</body>
</html>
`;

const ESSAY = `<html>\n<head>\n<title>Assignment: Essay</title>\n</head>\n<body>\n<p>Write it.</p>\n</body>\n</html>\n`;
const SETTINGS = `<?xml version="1.0" encoding="UTF-8"?>
<assignment identifier="gasg" xmlns="http://canvas.instructure.com/xsd/cccv1p0">
  <title>Essay</title>
  <due_at>2026-09-30T17:30:00</due_at>
  <lock_at/>
  <all_day_date>2026-09-30</all_day_date>
  <points_possible>30.0</points_possible>
</assignment>
`;

const MODULE_META = `<?xml version="1.0" encoding="UTF-8"?>
<modules xmlns="http://canvas.instructure.com/xsd/cccv1p0">
  <module identifier="gmod">
    <title>Week 1</title>
    <position>1</position>
    <items>
      <item identifier="gi1">
        <content_type>WikiPage</content_type>
        <title>Welcome</title>
        <identifierref>gpage</identifierref>
        <position>1</position>
      </item>
    </items>
  </module>
</modules>
`;

async function makeSample({ moduleMeta = MODULE_META } = {}) {
  const z = new JSZip();
  z.file('imsmanifest.xml', MANIFEST);
  z.file('wiki_content/welcome.html', PAGE);
  z.file('gasg/essay.html', ESSAY);
  z.file('gasg/assignment_settings.xml', SETTINGS);
  z.file('web_resources/pic.png', new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]), { binary: true });
  if (moduleMeta) z.file('course_settings/module_meta.xml', moduleMeta);
  return z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

async function entries(bytes) {
  const z = await JSZip.loadAsync(bytes, { createFolders: false });
  const out = [];
  for (const p of Object.keys(z.files)) if (!z.files[p].dir) out.push([p, await z.files[p].async('uint8array')]);
  return out;
}

async function assertOnlyChanged(origBytes, newBytes, changed) {
  const a = await entries(origBytes);
  const b = await entries(newBytes);
  assert.deepEqual(b.map((e) => e[0]), a.map((e) => e[0]), 'same entries in the same order');
  for (let i = 0; i < a.length; i++) {
    const same = Buffer.compare(Buffer.from(a[i][1]), Buffer.from(b[i][1])) === 0;
    if (changed.includes(a[i][0])) assert.ok(!same, `${a[i][0]} should have changed`);
    else assert.ok(same, `${a[i][0]} should be byte-identical`);
  }
}

test('unedited package round-trips byte-identically', async () => {
  const bytes = await makeSample();
  const pkg = await CanvasPackage.load(bytes, 's.imscc');
  const out = await pkg.generate({ type: 'uint8array' });
  await assertOnlyChanged(bytes, out, []);
});

test('field edits change only their files and validate', async () => {
  const bytes = await makeSample();
  const pkg = await CanvasPackage.load(bytes, 's.imscc');
  const course = await buildCourse(pkg);
  assert.deepEqual(course.items.map((i) => i.kind).sort(), ['assignment', 'file', 'page']);
  assert.equal(course.modules[0].children[0].item.kind, 'page');

  const page = course.items.find((i) => i.kind === 'page');
  await page.fields.find((f) => f.id === 'title').set(pkg, 'Welcome & hello');
  await page.body.set(pkg, (await page.body.get(pkg)).replace('Hello class.', 'Hello, class!'));
  const asg = course.items.find((i) => i.kind === 'assignment');
  await asg.fields.find((f) => f.id === 'title').set(pkg, 'Final essay');
  await asg.fields.find((f) => f.id === 'points').set(pkg, '50');
  await asg.fields.find((f) => f.id === 'due').set(pkg, '2026-10-02T09:00');

  const settings = await pkg.readText('gasg/assignment_settings.xml');
  assert.match(settings, /<title>Final essay<\/title>/);
  assert.match(settings, /<due_at>2026-10-02T09:00:00<\/due_at>/);
  assert.match(settings, /<all_day_date>2026-10-02<\/all_day_date>/);
  assert.match(await pkg.readText('gasg/essay.html'), /<title>Assignment: Final essay<\/title>/);
  const html = await pkg.readText('wiki_content/welcome.html');
  assert.equal(html, PAGE.replace('<title>Welcome</title>', '<title>Welcome &amp; hello</title>').replace('Hello class.', 'Hello, class!'));

  const v = await validateAgainstOriginal(pkg);
  assert.deepEqual(v.newErrors, []);
  const out = await pkg.generate({ type: 'uint8array' });
  await assertOnlyChanged(bytes, out, ['wiki_content/welcome.html', 'gasg/essay.html', 'gasg/assignment_settings.xml']);
});

test('setting text back to the original clears the change', async () => {
  const pkg = await CanvasPackage.load(await makeSample(), 's.imscc');
  const course = await buildCourse(pkg);
  const f = course.items.find((i) => i.kind === 'page').fields[0];
  await f.set(pkg, 'Changed');
  assert.equal(pkg.changedPaths().length, 1);
  await f.set(pkg, 'Welcome');
  assert.equal(pkg.changedPaths().length, 0);
});

test('renaming a module changes only its titles in the manifest and module_meta', async () => {
  const bytes = await makeSample();
  const pkg = await CanvasPackage.load(bytes, 's.imscc');
  const course = await buildCourse(pkg);
  const ed = course.modules[0].edit;
  assert.equal(ed.title, 'Week 1');
  assert.deepEqual(ed.paths, ['imsmanifest.xml', 'course_settings/module_meta.xml']);
  const f = ed.fields[0];
  assert.equal(await f.get(pkg), 'Week 1');

  await f.set(pkg, 'Week 1: Intro & <setup>');
  assert.equal(await pkg.readText('imsmanifest.xml'),
    MANIFEST.replace('<title>Week 1</title>', '<title>Week 1: Intro &amp; &lt;setup&gt;</title>'));
  assert.equal(await pkg.readText('course_settings/module_meta.xml'),
    MODULE_META.replace('<title>Week 1</title>', '<title>Week 1: Intro &amp; &lt;setup&gt;</title>'));
  const v = await validateAgainstOriginal(pkg);
  assert.deepEqual(v.newErrors, []);
  const out = await pkg.generate({ type: 'uint8array' });
  await assertOnlyChanged(bytes, out, ['imsmanifest.xml', 'course_settings/module_meta.xml']);

  const re = await CanvasPackage.load(out, 'out.imscc');
  assert.equal((await buildCourse(re)).modules[0].edit.title, 'Week 1: Intro & <setup>');
  // Rebuilding the open package (as the editor does after a revert) still sees the edit.
  const again = (await buildCourse(pkg)).modules[0].edit;
  assert.ok(again.isModified());

  await ed.revert(pkg);
  assert.deepEqual(pkg.changedPaths(), []);
});

test('a module missing from module_meta is read-only; without module_meta only the manifest changes', async () => {
  const bad = await CanvasPackage.load(await makeSample({ moduleMeta: MODULE_META.replace('identifier="gmod"', 'identifier="other"') }), 'b.imscc');
  const edBad = (await buildCourse(bad)).modules[0].edit;
  assert.deepEqual(edBad.fields, []);
  assert.match(edBad.note, /can’t be renamed/);

  const pkg = await CanvasPackage.load(await makeSample({ moduleMeta: null }), 'n.imscc');
  const ed = (await buildCourse(pkg)).modules[0].edit;
  await ed.fields[0].set(pkg, 'Start here');
  assert.deepEqual(pkg.changedPaths(), ['imsmanifest.xml']);
});

test('validation blocks broken XML, bad points and missing files', async () => {
  const pkg = await CanvasPackage.load(await makeSample(), 's.imscc');
  await pkg.setText('gasg/assignment_settings.xml', SETTINGS.replace('30.0', 'thirty'));
  let v = await validateAgainstOriginal(pkg);
  assert.ok(v.newErrors.some((i) => /not a number/.test(i.message)));
  await pkg.setText('gasg/assignment_settings.xml', SETTINGS.replace('</assignment>', ''));
  v = await validateAgainstOriginal(pkg);
  assert.ok(v.newErrors.some((i) => /well-formed/.test(i.message)));
  pkg.revertAll();
  pkg.remove('web_resources/pic.png');
  v = await validateAgainstOriginal(pkg);
  assert.ok(v.newErrors.some((i) => /pic\.png/.test(i.message)));
  assert.ok(v.newWarnings.some((i) => /Links to file/.test(i.message)));
});

test('compare and merge: accepted blocks only', async () => {
  const bytes = await makeSample();
  const A = await CanvasPackage.load(bytes, 'a.imscc');
  const Bedit = await CanvasPackage.load(bytes, 'b.imscc');
  await Bedit.setText('wiki_content/welcome.html', PAGE.replace('Hello class.', 'Hi all.').replace('<title>Welcome</title>', '<title>Hi</title>'));
  await Bedit.setText('gasg/assignment_settings.xml', SETTINGS.replace('30.0', '40.0'));
  Bedit.setBytes('web_resources/new.png', new Uint8Array([1, 2, 3]));
  const B = await CanvasPackage.load(await Bedit.generate({ type: 'uint8array' }), 'b.imscc');

  const list = await comparePackages(A, B);
  assert.deepEqual(list.map((e) => `${e.status}:${e.path}`).sort(),
    ['added:web_resources/new.png', 'modified:gasg/assignment_settings.xml', 'modified:wiki_content/welcome.html']);
  const st = new MergeState(A, B, list);
  const page = list.find((e) => e.path.endsWith('welcome.html'));
  assert.equal(page.ld.changeCount, 2);
  // Accept the body change (second block) only.
  st.set(page.path, 1, true);
  st.set(page.path, 0, false);
  st.setFile('gasg/assignment_settings.xml', true);
  const merged = await st.build('m.imscc');
  const html = await merged.readText('wiki_content/welcome.html');
  assert.match(html, /<title>Welcome<\/title>/);
  assert.match(html, /Hi all\./);
  assert.match(await merged.readText('gasg/assignment_settings.xml'), /40\.0/);
  assert.equal(merged.has('web_resources/new.png'), false);
  const v = await validateAgainstOriginal(merged);
  assert.deepEqual(v.newErrors, []);

  // Accepting the new file without a manifest entry is flagged.
  st.setFile('web_resources/new.png', true);
  const merged2 = await st.build('m.imscc');
  const v2 = await validateAgainstOriginal(merged2);
  assert.ok(v2.newWarnings.some((i) => i.path === 'web_resources/new.png'));
});

test('compare: a module rename is listed as a structure change tied to both files', async () => {
  const bytes = await makeSample();
  const A = await CanvasPackage.load(bytes, 'a.imscc');
  const Bedit = await CanvasPackage.load(bytes, 'b.imscc');
  await (await buildCourse(Bedit)).modules[0].edit.fields[0].set(Bedit, 'Week One & more');
  const B = await CanvasPackage.load(await Bedit.generate({ type: 'uint8array' }), 'b.imscc');

  const list = await comparePackages(A, B);
  const [courseA, courseB] = await Promise.all([buildCourse(A), buildCourse(B)]);
  const changes = structureChanges(courseA, courseB, list);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, 'module-renamed');
  assert.equal(changes[0].text, 'Module renamed: “Week 1” → “Week One & more”');
  assert.deepEqual(changes[0].blocks.map((b) => b.path).sort(), ['course_settings/module_meta.xml', 'imsmanifest.xml']);

  // Accepting the structure change's blocks carries the rename into the merge.
  const st = new MergeState(A, B, list);
  for (const b of changes[0].blocks) st.set(b.path, b.id, true);
  const merged = await st.build('m.imscc');
  assert.equal((await buildCourse(merged)).modules[0].edit.title, 'Week One & more');
});

test('due dates: assignments use due_at, pages their to-do date', async () => {
  const z = await JSZip.loadAsync(await makeSample());
  z.file('wiki_content/welcome.html', PAGE.replace('<head>', '<head>\n<meta name="todo_date" content="2026-09-17 22:00:00 UTC"/>'));
  const pkg = await CanvasPackage.load(await z.generateAsync({ type: 'uint8array' }), 's.imscc');
  const course = await buildCourse(pkg);
  assert.deepEqual(course.items.find((i) => i.kind === 'assignment').due, { at: '2026-09-30T17:30:00', label: 'Due' });
  assert.deepEqual(course.items.find((i) => i.kind === 'page').due, { at: '2026-09-17 22:00:00 UTC', label: 'To do' });

  assert.equal(parseCanvasDate('2026-09-17 22:00:00 UTC').toISOString(), '2026-09-17T22:00:00.000Z');
  const local = parseCanvasDate('2026-09-30T17:30:00');
  assert.deepEqual([local.getFullYear(), local.getMonth(), local.getDate(), local.getHours(), local.getMinutes()], [2026, 8, 30, 17, 30]);
  assert.equal(parseCanvasDate(''), null);
  assert.equal(parseCanvasDate('not a date'), null);
});

// Optional: run against a real export in Sample/ (not committed).
const sampleDir = new URL('../Sample/', import.meta.url);
const sampleFile = existsSync(sampleDir) && readdirSync(sampleDir).find((f) => /\.(imscc|zip)$/i.test(f));

test('real Canvas export round-trip', { skip: !sampleFile && 'no file in Sample/' }, async () => {
  const bytes = new Uint8Array(readFileSync(new URL(sampleFile, sampleDir)));
  const pkg = await CanvasPackage.load(bytes, sampleFile);
  const course = await buildCourse(pkg);
  const count = (k) => course.items.filter((i) => i.kind === k).length;
  console.log('items:', ['syllabus', 'page', 'assignment', 'discussion', 'announcement', 'quiz', 'link', 'lti', 'file'].map((k) => `${k}=${count(k)}`).join(' '));
  assert.ok(count('page') > 0);

  const base = await validateAgainstOriginal(pkg);
  console.log('pre-existing issues in the original export:', base.preexisting.length);
  assert.deepEqual(base.newErrors, []);

  const changed = new Set();
  const page = course.items.find((i) => i.kind === 'page' && i.body);
  await page.fields[0].set(pkg, page.title + ' (edited)');
  await page.body.set(pkg, (await page.body.get(pkg)) + '<p>Added by test</p>\n');
  changed.add(page.paths[0]);
  const asg = course.items.find((i) => i.kind === 'assignment' && i.fields.some((f) => f.id === 'points'));
  if (asg) {
    await asg.fields.find((f) => f.id === 'points').set(pkg, '42');
    changed.add(asg.paths.find((p) => p.endsWith('assignment_settings.xml')));
  }
  const disc = course.items.find((i) => (i.kind === 'discussion' || i.kind === 'announcement') && i.body);
  if (disc) {
    await disc.body.set(pkg, (await disc.body.get(pkg)) + '<p>Note & update</p>');
    changed.add(disc.body.path);
  }
  const syl = course.items.find((i) => i.kind === 'syllabus');
  if (syl) {
    await syl.body.set(pkg, (await syl.body.get(pkg)).replace(/<p>/, '<p>Edited. '));
    changed.add(syl.paths[0]);
  }
  const mod = course.modules.find((m) => m.edit && m.edit.fields.length);
  if (mod) {
    await mod.edit.fields[0].set(pkg, mod.edit.title + ' (renamed)');
    for (const p of mod.edit.paths) changed.add(p);
  }
  const v = await validateAgainstOriginal(pkg);
  assert.deepEqual(v.newErrors, [], JSON.stringify(v.newErrors));
  assert.deepEqual(new Set(pkg.changedPaths()), changed);

  const out = await pkg.generate({ type: 'uint8array' });
  await assertOnlyChanged(bytes, out, [...changed]);

  // Reload the output: it must parse, and the edits must read back.
  const re = await CanvasPackage.load(out, 'out.imscc');
  const course2 = await buildCourse(re);
  assert.equal(course2.items.length, course.items.length);
  assert.equal(course2.items.find((i) => i.key === page.key).title, page.title + ' (edited)');
  if (mod) {
    const mod2 = course2.modules.find((m) => m.id === mod.id);
    assert.equal(mod2.edit.title, mod.edit.title + ' (renamed)');
    assert.equal(await mod2.edit.fields[0].get(re), mod.edit.title + ' (renamed)');
  }
  if (disc) assert.match(await course2.items.find((i) => i.key === disc.key).body.get(re), /Note &amp; update|Note & update/);

  // Compare original vs edited and accept everything: must equal the edited package.
  const A = await CanvasPackage.load(bytes, 'a');
  const list = await comparePackages(A, re);
  assert.deepEqual(new Set(list.map((e) => e.path)), changed);
  const st = new MergeState(A, re, list);
  st.setAll(true);
  const merged = await st.build('m');
  for (const p of changed) assert.equal(await merged.readText(p), await re.readText(p));
});
