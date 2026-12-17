import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCsv, parseStudentAnalysis, quizTitleFromFileName, keptResults, stats,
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

test('attempts: highest score or latest attempt per student', () => {
  const q = parseStudentAnalysis(REPORT, 'q.csv');
  const hi = keptResults(q, 'highest');
  assert.equal(hi.size, 3);
  assert.deepEqual([hi.get('12').score, hi.get('12').attempt, hi.get('12').attemptCount], [1, 1, 2]);
  assert.equal(keptResults(q, 'latest').get('12').attempt, 2);
});

test('stats: average, range and share of points per question', () => {
  const q = parseStudentAnalysis(REPORT, 'q.csv');
  const s = stats([...keptResults(q).values()], q.questions);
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
