import './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getHtmlBody, setHtmlBody, getHtmlTitle, setHtmlTitle,
  getXmlChildText, setXmlChildText, getXmlChildAttr, setXmlChildAttr,
  getElementChildText, setElementChildText,
} from '../site/js/splice.js';
import { lineDiff, mergeLineDiff, diffArrays } from '../site/js/diff.js';
import { splitTopLevel, stitch } from '../site/js/html-chunks.js';

const HTML = `<html>
<head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8"/>
<title>Rock &amp; Roll</title>
<meta name="identifier" content="gabc"/>
</head>
<body>
<p>Hello</p>
</body>
</html>
`;

test('html body splice only touches the body', () => {
  assert.equal(getHtmlBody(HTML), '\n<p>Hello</p>\n');
  const out = setHtmlBody(HTML, '\n<p>Bye</p>\n');
  assert.equal(out, HTML.replace('<p>Hello</p>', '<p>Bye</p>'));
});

test('html title is decoded and re-escaped', () => {
  assert.equal(getHtmlTitle(HTML), 'Rock & Roll');
  const out = setHtmlTitle(HTML, 'A < B & C');
  assert.match(out, /<title>A &lt; B &amp; C<\/title>/);
  assert.equal(out.replace(/<title>.*<\/title>/, ''), HTML.replace(/<title>.*<\/title>/, ''));
});

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<assignment identifier="g1" xmlns="http://canvas.instructure.com/xsd/cccv1p0">
  <title>Old &amp; busted</title>
  <lock_at/>
  <rubric><title>Not this one</title></rubric>
  <points_possible>30.0</points_possible>
</assignment>
`;

test('xml child text: reads and writes only direct children of the root', () => {
  assert.equal(getXmlChildText(XML, 'title'), 'Old & busted');
  const out = setXmlChildText(XML, 'title', 'New <hot>');
  assert.match(out, /<title>New &lt;hot&gt;<\/title>/);
  assert.match(out, /<rubric><title>Not this one<\/title><\/rubric>/);
  assert.equal(getXmlChildText(XML, 'lock_at'), '');
  const locked = setXmlChildText(XML, 'lock_at', '2026-01-01T00:00:00');
  assert.match(locked, /<lock_at>2026-01-01T00:00:00<\/lock_at>/);
  assert.equal(setXmlChildText(XML, 'lock_at', ''), XML);
  assert.throws(() => setXmlChildText(XML, 'rubric', 'x'));
});

test('element child text by identifier touches only that element\'s own child', () => {
  const xml = `<modules>
  <module identifier="a"><title>A &amp; B</title><items><item identifier="i"><title>Item</title></item></items></module>
  <module identifier="b"><items><item identifier="j"><title>Inner</title></item></items><title>Second</title></module>
  <module identifier="c"><items/></module>
</modules>`;
  assert.equal(getElementChildText(xml, 'module', 'a', 'title'), 'A & B');
  assert.equal(getElementChildText(xml, 'module', 'b', 'title'), 'Second');
  assert.equal(getElementChildText(xml, 'module', 'c', 'title'), null);
  assert.equal(getElementChildText(xml, 'module', 'zzz', 'title'), null);
  const out = setElementChildText(xml, 'module', 'b', 'title', 'New <2>');
  assert.equal(out, xml.replace('<title>Second</title>', '<title>New &lt;2&gt;</title>'));
  assert.throws(() => setElementChildText(xml, 'module', 'c', 'title', 'x'));
  assert.throws(() => setElementChildText(xml, 'module', 'zzz', 'title', 'x'));
});

test('xml attribute splice', () => {
  const wl = '<?xml version="1.0"?>\n<webLink xmlns="x">\n  <title>T</title>\n  <url href="https://a.example/?a=1&amp;b=2"/>\n</webLink>';
  assert.equal(getXmlChildAttr(wl, 'url', 'href'), 'https://a.example/?a=1&b=2');
  const out = setXmlChildAttr(wl, 'url', 'href', 'https://b.example/?x="1"&y');
  assert.match(out, /href="https:\/\/b\.example\/\?x=&quot;1&quot;&amp;y"/);
});

test('line diff merge: all, none, partial', () => {
  const a = 'one\ntwo\nthree\nfour\nfive\n';
  const b = 'one\n2\nthree\nfour\nfive\nsix';
  const ld = lineDiff(a, b);
  assert.equal(ld.changeCount, 2);
  assert.equal(mergeLineDiff(ld, new Set([0, 1])), b);
  assert.equal(mergeLineDiff(ld, new Set()), a);
  assert.equal(mergeLineDiff(ld, new Set([0])), 'one\n2\nthree\nfour\nfive\n');
});

test('diff is correct on random inputs', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let t = 0; t < 300; t++) {
    const a = Array.from({ length: rnd(30) }, () => 'abcde'[rnd(5)]);
    const b = Array.from({ length: rnd(30) }, () => 'abcde'[rnd(5)]);
    const ops = diffArrays(a, b);
    const ra = [], rb = [];
    for (const o of ops) {
      if (o.op !== 'ins') ra.push(...a.slice(o.a[0], o.a[1]));
      if (o.op !== 'del') rb.push(...b.slice(o.b[0], o.b[1]));
      if (o.op === 'eq') assert.deepEqual(a.slice(o.a[0], o.a[1]), b.slice(o.b[0], o.b[1]));
    }
    assert.deepEqual(ra, a);
    assert.deepEqual(rb, b);
  }
});

test('top-level HTML chunks are lossless and stitch keeps untouched source', () => {
  const body = '\n<p>Keep <b>this</b>&nbsp;exactly</p>\n<img src="x.png">\n<p>Change me</p>\n';
  const chunks = splitTopLevel(body);
  assert.equal(chunks.join(''), body);
  assert.equal(chunks.length, 7);
  // Pretend normalization rewrites &nbsp; to a different form; untouched chunks must still come back verbatim.
  const normalize = (c) => c.replace(/&nbsp;/g, ' ');
  const edited = chunks.map(normalize);
  edited[5] = '<p>Changed</p>';
  assert.equal(stitch(body, edited, normalize), body.replace('<p>Change me</p>', '<p>Changed</p>'));
  assert.equal(splitTopLevel('<p>open<p>implied'), null);
});
