import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCsv, parseStudentAnalysis, quizTitleFromFileName, keptResults, stats,
  answerText, parseSubmitted, attemptsByStudent, lineUp, linkParts,
  normalizeGroups, parseGroupCsv, groupsToCsv,
} from '../site/js/quizresults.js';

// Same layout as a Canvas Student Analysis report; made-up students.
const REPORT = `name,id,sis_id,section,section_id,section_sis_id,submitted,attempt,"101: Pick the ""odd"" one, please",1.0,"102: Two
lines",2.0,n correct,n incorrect,score
Ada Example,11,S11,Sec 1,9,X,2026-10-19 18:43:10 UTC,1,"A, B",1.0,32/36,2.0,2,0,3.0
Bo Example,12,S12,Sec 1,9,X,2026-10-19 18:40:00 UTC,1,C,0.0,16/36,1.0,0,2,1.0
Bo Example,12,S12,Sec 1,9,X,2026-10-19 19:40:00 UTC,2,C,0.0,,,0,1,0.0
Cy Example,13,S13,Sec 1,9,X,2026-10-19 18:30:00 UTC,1,A,1.0,32/36,2.0,2,0,3.0
`;

test('csv: quotes, commas, doubled quotes and line breaks inside fields', () => {
  assert.deepEqual(parseCsv('﻿a,"b,c","d ""e""","f\ng"\r\n1,2,3,4\n\n'), [['a', 'b,c', 'd "e"', 'f\ng'], ['1', '2', '3', '4']]);
});

test('student analysis: questions, answers, points and scores', () => {
  const q = parseStudentAnalysis(REPORT, 'Quiz - _Balancing_ Quiz Student Analysis Report.csv');
  assert.equal(q.title, 'Quiz - “Balancing”');
  assert.deepEqual(q.questions, [{ id: '101', text: 'Pick the "odd" one, please', max: 1 }, { id: '102', text: 'Two\nlines', max: 2 }]);
  assert.equal(q.maxScore, 3);
  assert.equal(q.attempts.length, 4);
  assert.deepEqual(q.attempts[0].answers, [{ text: 'A, B', points: 1 }, { text: '32/36', points: 2 }]);
  assert.equal(q.attempts[2].answers[1].points, null, 'blank points stay blank');
  assert.throws(() => parseStudentAnalysis('a,b\n1,2', 'x.csv'), /Student Analysis/);
  assert.equal(quizTitleFromFileName('Midterm Student Analysis Report.csv'), 'Midterm');
});

test('attempts: the last one by default, or the first or the highest score', () => {
  const q = parseStudentAnalysis(REPORT, 'q.csv');
  const last = keptResults(q);
  assert.equal(last.size, 3);
  assert.deepEqual([last.get('12').attempt, last.get('12').attemptNo, last.get('12').attemptCount, last.get('12').score], [2, 2, 2, 0]);
  assert.deepEqual([keptResults(q, 'first').get('12').attemptNo, keptResults(q, 'highest').get('12').score], [1, 1]);
  assert.deepEqual([last.get('11').attemptNo, last.get('11').attemptCount], [1, 1]);
  assert.deepEqual(attemptsByStudent(q).get('12').map((a) => a.attempt), [1, 2]);
});

test('dates: the middle submission of a report, and its range', () => {
  const q = parseStudentAnalysis(REPORT, 'q.csv');
  assert.equal(q.date.toISOString(), '2026-10-19T18:40:00.000Z');
  assert.equal(q.first.toISOString(), '2026-10-19T18:30:00.000Z');
  assert.equal(q.last.toISOString(), '2026-10-19T19:40:00.000Z');
  assert.equal(parseSubmitted('2026-10-19T18:43:10Z').toISOString(), '2026-10-19T18:43:10.000Z');
  assert.equal(parseSubmitted(''), null);
});

test('open answers: HTML and entities become plain text with line breaks', () => {
  assert.equal(answerText('<p>We split the work.</p><p>Next week: <strong>tests</strong> &amp; docs</p>'), 'We split the work.\nNext week: tests & docs');
  assert.equal(answerText('<ul><li>One</li><li>Two</li></ul>'), '• One\n• Two');
  assert.equal(answerText('Line one<br>Line&nbsp;two<script>x()</script>'), 'Line one\nLine two');
  assert.equal(answerText('  plain\r\n\r\n\r\n\r\ntext  '), 'plain\n\ntext');
  assert.equal(answerText('3 < 4 and 5 > 2'), '3 < 4 and 5 > 2', 'a lone < is not a tag');
});

test('links: http(s) addresses are found; HTML links keep their address', () => {
  assert.deepEqual(linkParts('See https://example.org/a?b=1. Or (http://x.io/y).'), [
    { text: 'See ' }, { url: 'https://example.org/a?b=1' }, { text: '. Or (' }, { url: 'http://x.io/y' }, { text: ').' }]);
  assert.deepEqual(linkParts('Wiki https://en.wikipedia.org/wiki/Foo_(bar) done'), [
    { text: 'Wiki ' }, { url: 'https://en.wikipedia.org/wiki/Foo_(bar)' }, { text: ' done' }], 'balanced brackets stay');
  assert.deepEqual(linkParts('javascript:alert(1) ftp://x.org www.x.org'), [{ text: 'javascript:alert(1) ftp://x.org www.x.org' }], 'only http and https');
  assert.deepEqual(linkParts(''), []);

  assert.equal(answerText('<p>Play <a href="https://x.org/game">my game</a> now</p>'), 'Play my game (https://x.org/game) now');
  assert.equal(answerText('<a href="https://x.org">https://x.org</a>'), 'https://x.org', 'no repeat when the words are the address');
  assert.equal(answerText('<a href="javascript:alert(1)">click</a>'), 'click', 'other links keep only their words');
});

// A survey: open questions, no points columns and no score.
const SURVEY_1 = `name,id,sis_id,section,section_id,section_sis_id,submitted,attempt,201: What did your team do this week?,202: Any blockers?
Ada Example,11,S11,Sec 1,9,X,2026-10-05 10:00:00 UTC,1,"<p>Built the <em>level</em>.</p>",None
Bo Example,12,S12,Sec 1,9,X,2026-10-06 10:00:00 UTC,1,Art pass,
`;
const SURVEY_2 = `name,id,sis_id,section,section_id,section_sis_id,submitted,attempt,301: What did your team do this week?,302: How confident are you?
Ada Example,11,S11,Sec 1,9,X,2026-10-12 10:00:00 UTC,1,Playtested,Very
`;

test('surveys: questions without points columns; reports line up by question text', () => {
  const a = parseStudentAnalysis(SURVEY_1, 'Week 1 Survey Student Analysis Report.csv');
  assert.deepEqual(a.questions.map((x) => [x.id, x.max]), [['201', null], ['202', null]]);
  assert.deepEqual(a.attempts[0].answers, [{ text: 'Built the level.', points: null }, { text: 'None', points: null }]);
  assert.equal(a.maxScore, 0);
  assert.equal(a.attempts[0].score, null);

  const b = parseStudentAnalysis(SURVEY_2, 'Week 2 Survey Student Analysis Report.csv');
  const { reports, questions } = lineUp([b, a]);
  assert.deepEqual(reports.map((r) => r.title), ['Week 1 Survey', 'Week 2 Survey'], 'ordered by date');
  assert.deepEqual(questions.map((q) => [q.text, [...q.at.entries()]]), [
    ['What did your team do this week?', [[a.key, 0], [b.key, 0]]],
    ['Any blockers?', [[a.key, 1]]],
    ['How confident are you?', [[b.key, 1]]],
  ], 'the returning question is matched across new question ids');
});

test('stats: average, range and share of points per question', () => {
  const q = parseStudentAnalysis(REPORT, 'q.csv');
  const s = stats([...keptResults(q, 'highest').values()], q.questions);
  assert.deepEqual([s.n, s.min, s.max], [3, 1, 3]);
  assert.ok(Math.abs(s.avg - 7 / 3) < 1e-9);
  assert.ok(Math.abs(s.perQuestion[0] - 2 / 3) < 1e-9);
  assert.ok(Math.abs(s.perQuestion[1] - 5 / 6) < 1e-9);
  assert.deepEqual(stats([], q.questions), { n: 0, avg: null, min: null, max: null, perQuestion: [null, null] });
});

test('groups: Canvas group category roster, matched by Canvas user id', () => {
  const roster = new Map([['11', 'Ada Example'], ['12', 'Bo Example'], ['13', 'Cy Example']]);
  const csv = `name,canvas_user_id,user_id,login_id,sections,group_name,canvas_group_id,group_id
Ada Example,11,S11,ada,Sec 1,Team 1,500,
Someone Else,99,S99,se,Sec 1,Team 2,501,
Cy E.,13,S13,cy,Sec 1,Team 2,501,
`;
  const g = parseGroupCsv(csv, roster);
  assert.deepEqual(g.groups, ['Team 1', 'Team 2']);
  assert.deepEqual(g.members, { 11: 'Team 1', 99: 'Team 2', 13: 'Team 2' }, 'unknown ids are kept for later quizzes');
  assert.deepEqual(g.names, { 11: 'Ada Example', 99: 'Someone Else', 13: 'Cy Example' });
  assert.deepEqual(g.unmatched, []);
});

test('groups: a simple name,group list, matched by name; round-trips through export', () => {
  const roster = new Map([['11', 'Ada Example'], ['12', 'Bo Example']]);
  const g = parseGroupCsv('Student,Group\nada example,Red\nNobody,Red\n,Blue\n', roster);
  assert.deepEqual(g.groups, ['Red', 'Blue']);
  assert.deepEqual(g.members, { 11: 'Red' });
  assert.deepEqual(g.unmatched, ['Nobody']);
  assert.throws(() => parseGroupCsv('a,b\n1,2', roster), /group column/);

  const groups = normalizeGroups({ groups: ['Red', 'Blue', 'Red', ''], members: { 11: 'Red', 12: 'Gone' }, names: { 11: 'Ada Example', 12: 'Bo' } });
  assert.deepEqual(groups, { groups: ['Red', 'Blue'], members: { 11: 'Red' }, names: { 11: 'Ada Example' } });
  const back = parseGroupCsv(groupsToCsv(groups, roster), roster);
  assert.deepEqual([back.groups, back.members], [['Red', 'Blue'], { 11: 'Red' }], 'empty groups survive');
});
