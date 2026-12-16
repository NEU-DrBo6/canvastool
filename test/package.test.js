import { JSZip } from './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { CanvasPackage } from '../site/js/package.js';
import { buildCourse, parseCanvasDate, parseRubrics, groupSettings, parseGrading, RUBRICS, ASSIGNMENT_GROUPS, COURSE_SETTINGS, GRADING_STANDARDS } from '../site/js/course.js';
import { validateAgainstOriginal } from '../site/js/validate.js';
import { comparePackages, MergeState, structureChanges, relatedBlocks, isWholeFile } from '../site/js/compare.js';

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

const RUBRICS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rubrics xmlns="http://canvas.instructure.com/xsd/cccv1p0">
  <rubric identifier="grub">
    <title>Essay &amp; style</title>
    <points_possible>20.0</points_possible>
    <hide_points>false</hide_points>
    <criteria>
      <criterion>
        <criterion_id>_1</criterion_id>
        <points>20.0</points>
        <description>Argument</description>
        <long_description>Line one
&lt;script&gt;alert(1)&lt;/script&gt;</long_description>
        <ratings>
          <rating><description>Full</description><points>20.0</points><long_description>Clear thesis</long_description></rating>
          <rating><description>None</description><points>0.0</points></rating>
        </ratings>
      </criterion>
    </criteria>
  </rubric>
  <rubric identifier="gunused"><title>Spare</title><points_possible>5</points_possible><criteria/></rubric>
</rubrics>
`;

async function makeSample({ moduleMeta = MODULE_META, settings = SETTINGS, rubrics = null } = {}) {
  const z = new JSZip();
  z.file('imsmanifest.xml', MANIFEST);
  z.file('wiki_content/welcome.html', PAGE);
  z.file('gasg/essay.html', ESSAY);
  z.file('gasg/assignment_settings.xml', settings);
  if (rubrics) z.file(RUBRICS, rubrics);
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
const WITH_RUBRIC = SETTINGS.replace('</assignment>', '  <rubric_identifierref>grub</rubric_identifierref>\n</assignment>');

test('rubrics: parsed as plain text and linked both ways', async () => {
  const map = parseRubrics(RUBRICS_XML);
  const r = map.get('grub');
  assert.equal(r.title, 'Essay & style');
  assert.equal(r.points, 20);
  assert.equal(r.criteria.length, 1);
  assert.equal(r.criteria[0].longDescription, 'Line one\n<script>alert(1)</script>', 'markup stays text');
  assert.deepEqual(r.criteria[0].ratings.map((x) => [x.description, x.points, x.longDescription]), [['Full', 20, 'Clear thesis'], ['None', 0, '']]);
  assert.deepEqual(map.get('gunused').criteria, []);

  const pkg = await CanvasPackage.load(await makeSample({ settings: WITH_RUBRIC, rubrics: RUBRICS_XML }), 's.imscc');
  const course = await buildCourse(pkg);
  const asg = course.items.find((i) => i.kind === 'assignment');
  assert.equal(asg.rubricEntry.rubric.id, 'grub');
  assert.deepEqual(course.rubrics.map((x) => [x.title, x.usedBy.length]).sort(), [['Essay & style', 1], ['Spare', 0]]);
  assert.ok(!course.items.some((i) => i.kind === 'rubric'), 'rubrics are not course items');
});

test('group assignments: group set name and grading read from the settings', async () => {
  assert.equal(groupSettings(SETTINGS), null);
  assert.equal(groupSettings('<assignment><has_group_category>false</has_group_category></assignment>'), null);
  assert.deepEqual(groupSettings('<assignment><has_group_category>true</has_group_category></assignment>'), { set: null, individually: false });
  assert.deepEqual(groupSettings('<x><group_category>Teams &amp; Pairs</group_category><grade_group_students_individually>true</grade_group_students_individually></x>'),
    { set: 'Teams & Pairs', individually: true });

  const grouped = SETTINGS.replace('</assignment>', `  <has_group_category>true</has_group_category>
  <group_category>Project Teams</group_category>
  <grade_group_students_individually>false</grade_group_students_individually>
</assignment>`);
  const pkg = await CanvasPackage.load(await makeSample({ settings: grouped }), 's.imscc');
  const course = await buildCourse(pkg);
  assert.deepEqual(course.items.find((i) => i.kind === 'assignment').group, { set: 'Project Teams', individually: false });
  assert.equal(course.items.find((i) => i.kind === 'page').group, undefined);
});

const GROUPS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<assignmentGroups xmlns="http://canvas.instructure.com/xsd/cccv1p0">
  <assignmentGroup identifier="gexams"><title>Exams</title><position>2</position><group_weight>60.0</group_weight></assignmentGroup>
  <assignmentGroup identifier="ghw"><title>Homework &amp; essays</title><position>1</position><group_weight>40.0</group_weight>
    <rules>
      <rule><drop_type>drop_lowest</drop_type><drop_count>2</drop_count></rule>
      <rule><drop_type>never_drop</drop_type><identifierref>gasg</identifierref></rule>
    </rules>
  </assignmentGroup>
</assignmentGroups>
`;
const COURSE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<course identifier="gc" xmlns="http://canvas.instructure.com/xsd/cccv1p0">
  <group_weighting_scheme>percent</group_weighting_scheme>
  <grading_standard_enabled>true</grading_standard_enabled>
  <grading_standard_identifier_ref>gstd</grading_standard_identifier_ref>
</course>
`;
const STANDARDS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<gradingStandards xmlns="http://canvas.instructure.com/xsd/cccv1p0">
  <gradingStandard identifier="gstd" version="2"><title>Pass/fail-ish</title><data>[["Pass", 0.6], ["Fail", 0.0]]</data></gradingStandard>
</gradingStandards>
`;

test('grading: groups, weights, drop rules and the letter-grade scheme', async () => {
  const g = parseGrading(GROUPS_XML, COURSE_XML, STANDARDS_XML);
  assert.equal(g.weighted, true);
  assert.deepEqual(g.groups.map((x) => [x.title, x.weight, x.dropLowest, x.neverDrop]),
    [['Homework & essays', 40, 2, ['gasg']], ['Exams', 60, 0, []]], 'sorted by position');
  assert.deepEqual(g.scheme, { title: 'Pass/fail-ish', rows: [['Pass', 0.6], ['Fail', 0]] });

  assert.equal(parseGrading(null, '<course><grading_standard_enabled>true</grading_standard_enabled></course>', null).scheme.title, 'Canvas default scheme');
  const empty = parseGrading(null, null, null);
  assert.deepEqual([empty.weighted, empty.groups, empty.scheme], [false, [], null]);
  assert.deepEqual(parseGrading('<assignmentGroups><broken', '<course', null).groups, []);

  const z = await JSZip.loadAsync(await makeSample({ settings: SETTINGS.replace('</assignment>', '  <assignment_group_identifierref>ghw</assignment_group_identifierref>\n</assignment>') }));
  z.file(ASSIGNMENT_GROUPS, GROUPS_XML);
  z.file(COURSE_SETTINGS, COURSE_XML);
  z.file(GRADING_STANDARDS, STANDARDS_XML);
  const pkg = await CanvasPackage.load(await z.generateAsync({ type: 'uint8array' }), 's.imscc');
  const course = await buildCourse(pkg);
  const asg = course.items.find((i) => i.kind === 'assignment');
  assert.equal(asg.assignmentGroup.title, 'Homework & essays');
  assert.equal(asg.points, 30);
  assert.deepEqual(course.grading.groups[0].items, [asg]);
  assert.deepEqual(course.gradingEntry.paths, [ASSIGNMENT_GROUPS, COURSE_SETTINGS, GRADING_STANDARDS]);
  assert.equal(course.items.find((i) => i.kind === 'page').assignmentGroup, undefined, 'pages are not graded');

  const plain = await buildCourse(await CanvasPackage.load(await makeSample(), 's.imscc'));
  assert.deepEqual(plain.grading.ungrouped.map((i) => i.kind), ['assignment']);
});

test('rubrics: a missing rubric or broken rubrics.xml still opens the course', async () => {
  let course = await buildCourse(await CanvasPackage.load(await makeSample({ settings: WITH_RUBRIC }), 's.imscc'));
  const asg = course.items.find((i) => i.kind === 'assignment');
  assert.equal(asg.rubricRef, 'grub');
  assert.equal(asg.rubricEntry, null);
  assert.deepEqual(course.rubrics, []);

  course = await buildCourse(await CanvasPackage.load(await makeSample({ settings: WITH_RUBRIC, rubrics: '<rubrics><rubric' }), 's.imscc'));
  assert.equal(course.items.find((i) => i.kind === 'assignment').rubricEntry, null);
  assert.deepEqual(course.rubrics, []);
});

test('rubrics: edits to the assignment leave rubrics.xml byte-identical', async () => {
  const bytes = await makeSample({ settings: WITH_RUBRIC, rubrics: RUBRICS_XML });
  const pkg = await CanvasPackage.load(bytes, 's.imscc');
  const asg = (await buildCourse(pkg)).items.find((i) => i.kind === 'assignment');
  await asg.fields.find((f) => f.id === 'points').set(pkg, '25');
  await asg.fields.find((f) => f.id === 'title').set(pkg, 'Essay 2');
  assert.match(await pkg.readText('gasg/assignment_settings.xml'), /<rubric_identifierref>grub<\/rubric_identifierref>/);
  await assertOnlyChanged(bytes, await pkg.generate({ type: 'uint8array' }), ['gasg/assignment_settings.xml', 'gasg/essay.html']);
});

test('compare: rubrics.xml and other read-only data are decided as a whole file', async () => {
  for (const p of [RUBRICS, 'course_settings/assignment_groups.xml', 'gquiz/assessment_qti.xml', 'non_cc_assessments/gquiz.xml.qti']) assert.ok(isWholeFile(p), p);
  for (const p of ['imsmanifest.xml', 'course_settings/module_meta.xml', 'course_settings/syllabus.html', 'gquiz/assessment_meta.xml', 'wiki_content/a.html']) assert.ok(!isWholeFile(p), p);

  const bytes = await makeSample({ settings: WITH_RUBRIC, rubrics: RUBRICS_XML });
  const A = await CanvasPackage.load(bytes, 'a.imscc');
  const Bedit = await CanvasPackage.load(bytes, 'b.imscc');
  // Two separate changes in rubrics.xml: one criterion's points, and a rubric title far below.
  await Bedit.setText(RUBRICS, RUBRICS_XML.replace('<points>20.0</points>\n        <description>Argument', '<points>15.0</points>\n        <description>Argument').replace('<title>Spare</title>', '<title>Spare 2</title>'));
  const B = await CanvasPackage.load(await Bedit.generate({ type: 'uint8array' }), 'b.imscc');

  const list = await comparePackages(A, B);
  const e = list.find((x) => x.path === RUBRICS);
  assert.ok(e.whole);
  assert.equal(e.ld.changeCount, 2, 'both changes are still shown');
  const st = new MergeState(A, B, list);
  assert.equal(st.units(e), 1, 'but decided as one unit');

  // A per-block decision cannot take part of the file.
  st.set(RUBRICS, 1, true);
  assert.deepEqual(st.summary(e), { accepted: 1, rejected: 0, pending: 0, total: 1 });
  assert.equal(await (await st.build('m.imscc')).readText(RUBRICS), await B.readText(RUBRICS));

  st.setFile(RUBRICS, false);
  const merged = await st.build('m.imscc');
  assert.equal(merged.isModified(RUBRICS), false, 'rejected: A is kept byte for byte');

  st.setFile(RUBRICS, undefined);
  assert.equal(st.summary(e).pending, 1);
  assert.equal((await st.build('m.imscc')).isModified(RUBRICS), false, 'undecided: left out');
});

test('compare: related changes in a whole file point at the whole file', async () => {
  const bytes = await makeSample({ rubrics: RUBRICS_XML });
  const A = await CanvasPackage.load(bytes, 'a.imscc');
  const Bedit = await CanvasPackage.load(bytes, 'b.imscc');
  Bedit.setBytes('web_resources/extra.png', new Uint8Array([9, 9]));
  await Bedit.setText(RUBRICS, RUBRICS_XML.replace('Clear thesis', 'Clear thesis, see extra.png').replace('<title>Spare</title>', '<title>extra.png spare</title>'));
  const B = await CanvasPackage.load(await Bedit.generate({ type: 'uint8array' }), 'b.imscc');
  const st = new MergeState(A, B, await comparePackages(A, B));
  assert.deepEqual(relatedBlocks(st, 'web_resources/extra.png').filter((r) => r.path === RUBRICS), [{ path: RUBRICS, id: 0 }]);
});

test('unpublished content is flagged from each place Canvas stores it', async () => {
  const z = await JSZip.loadAsync(await makeSample());
  z.file('wiki_content/welcome.html', PAGE.replace('<meta name="identifier" content="gpage"/>', '<meta name="identifier" content="gpage"/>\n<meta name="workflow_state" content="unpublished"/>'));
  z.file('gasg/assignment_settings.xml', SETTINGS.replace('<title>Essay</title>', '<title>Essay</title>\n  <workflow_state>published</workflow_state>'));
  z.file('course_settings/module_meta.xml', MODULE_META.replace('<title>Week 1</title>', '<title>Week 1</title>\n    <workflow_state>unpublished</workflow_state>')
    .replace('<content_type>WikiPage</content_type>', '<content_type>WikiPage</content_type>\n        <workflow_state>unpublished</workflow_state>'));
  z.file('course_settings/files_meta.xml', `<?xml version="1.0" encoding="UTF-8"?>
<fileMeta xmlns="http://canvas.instructure.com/xsd/cccv1p0"><files><file identifier="gimg"><locked>true</locked></file></files></fileMeta>
`);
  const course = await buildCourse(await CanvasPackage.load(await z.generateAsync({ type: 'uint8array' }), 's.imscc'));
  const by = (k) => course.items.find((i) => i.kind === k);
  assert.equal(by('page').unpublished, true);
  assert.equal(by('assignment').unpublished, false);
  assert.equal(by('file').unpublished, true);
  assert.equal(course.modules[0].unpublished, true);
  assert.equal(course.modules[0].children[0].unpublished, true, 'module item state');
  assert.equal(course.modules[0].children[1].unpublished, false);
});

test('a text header is renamed in the manifest and module_meta only', async () => {
  const man = MANIFEST.replace('<item identifier="gi2" identifierref="gasg">', '<item identifier="gsub"><title>PIXEL ART</title></item>\n          <item identifier="gi2" identifierref="gasg">');
  const meta = MODULE_META.replace('    </items>', `      <item identifier="gsub">
        <content_type>ContextModuleSubHeader</content_type>
        <workflow_state>active</workflow_state>
        <title>PIXEL ART</title>
        <position>2</position>
      </item>
    </items>`);
  const z = await JSZip.loadAsync(await makeSample({ moduleMeta: meta }));
  z.file('imsmanifest.xml', man);
  const bytes = await z.generateAsync({ type: 'uint8array' });
  const pkg = await CanvasPackage.load(bytes, 's.imscc');
  const course = await buildCourse(pkg);
  const sub = course.titleEdits.find((e) => e.kind === 'subheader');
  assert.ok(sub, 'text header is editable');
  assert.equal(sub.title, 'PIXEL ART');
  assert.equal(sub.key, 'subheader:gsub');
  await sub.fields[0].set(pkg, 'Pixel Art & Animation');
  sub.title = 'Pixel Art & Animation';
  assert.ok(sub.isModified());

  const m = await pkg.readText('imsmanifest.xml');
  assert.match(m, /<item identifier="gsub"><title>Pixel Art &amp; Animation<\/title><\/item>/);
  assert.match(m, /<title>Week 1<\/title>/, 'module name untouched');
  const mm = await pkg.readText('course_settings/module_meta.xml');
  assert.match(mm, /<title>Pixel Art &amp; Animation<\/title>/);
  assert.equal((mm.match(/<title>Week 1<\/title>/g) || []).length, 1);
  assert.deepEqual(await (await validateAgainstOriginal(pkg)).newErrors, []);
  await assertOnlyChanged(bytes, await pkg.generate({ type: 'uint8array' }), ['imsmanifest.xml', 'course_settings/module_meta.xml']);

  // Revert restores both files exactly.
  await sub.revert(pkg);
  assert.equal(pkg.isModified('imsmanifest.xml'), false);
  assert.equal(pkg.isModified('course_settings/module_meta.xml'), false);
});

// Page, assignment and module all store a published state; both items are in the module.
async function makePublishSample() {
  const meta = MODULE_META.replace('<title>Week 1</title>', '<title>Week 1</title>\n    <workflow_state>active</workflow_state>')
    .replace('<content_type>WikiPage</content_type>', '<content_type>WikiPage</content_type>\n        <workflow_state>active</workflow_state>')
    .replace('    </items>', `      <item identifier="gi2">
        <content_type>Assignment</content_type>
        <workflow_state>unpublished</workflow_state>
        <title>Essay</title>
        <identifierref>gasg</identifierref>
        <position>2</position>
      </item>
    </items>`);
  const z = await JSZip.loadAsync(await makeSample({
    moduleMeta: meta,
    settings: SETTINGS.replace('<title>Essay</title>', '<title>Essay</title>\n  <workflow_state>unpublished</workflow_state>'),
  }));
  z.file('wiki_content/welcome.html', PAGE.replace('<meta name="identifier" content="gpage"/>', '<meta name="identifier" content="gpage"/>\n<meta name="workflow_state" content="active"/>'));
  return z.generateAsync({ type: 'uint8array' });
}

test('publish switch: changes the item and its module entries together', async () => {
  const bytes = await makePublishSample();
  const pkg = await CanvasPackage.load(bytes, 's.imscc');
  const course = await buildCourse(pkg);
  const page = course.items.find((i) => i.kind === 'page');
  const asg = course.items.find((i) => i.kind === 'assignment');
  assert.deepEqual([page.publish.current, asg.publish.current], [true, false]);
  assert.deepEqual(page.publish.paths, ['wiki_content/welcome.html', 'course_settings/module_meta.xml']);

  await page.publish.set(pkg, false);
  await asg.publish.set(pkg, true);
  const html = await pkg.readText('wiki_content/welcome.html');
  assert.match(html, /<meta name="workflow_state" content="unpublished"\/>/);
  assert.match(await pkg.readText('gasg/assignment_settings.xml'), /<workflow_state>published<\/workflow_state>/);
  const meta = await pkg.readText('course_settings/module_meta.xml');
  assert.match(meta, /<item identifier="gi1">\s*<content_type>WikiPage<\/content_type>\s*<workflow_state>unpublished</);
  assert.match(meta, /<item identifier="gi2">\s*<content_type>Assignment<\/content_type>\s*<workflow_state>active</);
  assert.match(meta, /<title>Week 1<\/title>\s*<workflow_state>active</, 'module state untouched');
  await assertOnlyChanged(bytes, await pkg.generate({ type: 'uint8array' }), ['wiki_content/welcome.html', 'gasg/assignment_settings.xml', 'course_settings/module_meta.xml']);
  const v = await validateAgainstOriginal(pkg);
  assert.deepEqual([v.newErrors, v.newWarnings], [[], []]);

  // Switching back restores every file byte for byte.
  await page.publish.set(pkg, true);
  await asg.publish.set(pkg, false);
  assert.deepEqual(pkg.changedPaths(), []);

  // Modules switch on their own <module>; their items are not changed.
  const mod = course.modules[0].edit;
  await mod.publish.set(pkg, false);
  assert.deepEqual(pkg.changedPaths(), ['course_settings/module_meta.xml']);
  assert.match(await pkg.readText('course_settings/module_meta.xml'), /<title>Week 1<\/title>\s*<workflow_state>unpublished</);
  assert.equal((await buildCourse(pkg)).items.find((i) => i.kind === 'page').publish.current, true);
});

test('publish switch: only offered where the state is already stored', async () => {
  // The basic sample has no workflow_state anywhere: nothing would be replaced, so no switch.
  const course = await buildCourse(await CanvasPackage.load(await makeSample(), 's.imscc'));
  assert.equal(course.items.find((i) => i.kind === 'page').publish, null);
  assert.equal(course.items.find((i) => i.kind === 'assignment').publish, null);
  assert.equal(course.items.find((i) => i.kind === 'file').publish, undefined);
});

test('validation warns when a module entry and its content disagree', async () => {
  const pkg = await CanvasPackage.load(await makePublishSample(), 's.imscc');
  const page = (await buildCourse(pkg)).items.find((i) => i.kind === 'page');
  await page.fields[0].set(pkg, 'Welcome'); // no-op title, to touch nothing else
  await pkg.setText(page.paths[0], (await pkg.readText(page.paths[0])).replace('content="active"', 'content="unpublished"'));
  const v = await validateAgainstOriginal(pkg);
  assert.equal(v.newErrors.length, 0);
  assert.deepEqual(v.newWarnings.map((w) => w.message), ['Module entry “Welcome” is published, but the content it points to is unpublished.']);
});

const sampleFile = existsSync(sampleDir) && readdirSync(sampleDir).find((f) => /\.(imscc|zip)$/i.test(f));

test('real Canvas export round-trip', { skip: !sampleFile && 'no file in Sample/' }, async () => {
  const bytes = new Uint8Array(readFileSync(new URL(sampleFile, sampleDir)));
  const pkg = await CanvasPackage.load(bytes, sampleFile);
  const course = await buildCourse(pkg);
  const count = (k) => course.items.filter((i) => i.kind === k).length;
  console.log('items:', ['syllabus', 'page', 'assignment', 'discussion', 'announcement', 'quiz', 'link', 'lti', 'file'].map((k) => `${k}=${count(k)}`).join(' '));
  assert.ok(count('page') > 0);
  const linked = course.items.filter((i) => i.rubricRef);
  console.log('rubrics:', course.rubrics.length, 'linked items:', linked.length, 'missing:', linked.filter((i) => !i.rubricEntry).length);
  if (pkg.has(RUBRICS)) assert.ok(course.rubrics.length > 0);
  console.log('unpublished:', course.items.filter((i) => i.unpublished).map((i) => i.kind).sort().join(' ') || 'none',
    '| modules:', course.modules.filter((m) => m.unpublished).length);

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
  console.log('editable text headers:', course.titleEdits.filter((e) => e.kind === 'subheader' && e.fields.length).length,
    'of', course.titleEdits.filter((e) => e.kind === 'subheader').length);
  const mod = course.modules.find((m) => m.edit && m.edit.fields.length);
  if (mod) {
    await mod.edit.fields[0].set(pkg, mod.edit.title + ' (renamed)');
    for (const p of mod.edit.paths) changed.add(p);
  }
  // Unpublish an assignment that sits in the most module entries.
  const pubAsg = course.items.filter((i) => i.kind === 'assignment' && i.publish && i.publish.current && i !== asg)
    .sort((x, y) => y.publish.paths.length - x.publish.paths.length)[0];
  if (pubAsg) {
    await pubAsg.publish.set(pkg, false);
    for (const p of pubAsg.publish.paths) changed.add(p);
    console.log('publish switch on', pubAsg.title, '->', pubAsg.publish.paths.join(', '));
  }
  console.log('publish switches:', course.items.filter((i) => i.publish).length, 'items,',
    course.titleEdits.filter((e) => e.publish).length, 'modules/text headers');
  const v = await validateAgainstOriginal(pkg);
  assert.deepEqual(v.newErrors, [], JSON.stringify(v.newErrors));
  assert.deepEqual(new Set(pkg.changedPaths()), changed);
  assert.deepEqual(v.newWarnings, [], JSON.stringify(v.newWarnings));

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
