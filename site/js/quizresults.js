// Quiz results by group: reads Canvas "Student Analysis" reports (CSV) and
// works out per-group statistics. Groups are not in Canvas exports or reports,
// so they are defined in the browser (or imported from a CSV) and only the
// student id -> group name mapping is kept, in localStorage.

// RFC 4180 CSV: quoted fields may hold commas, quotes ("") and line breaks.
export function parseCsv(text) {
  const s = text.replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim() !== ''));
}

const num = (v) => {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

// Canvas names the file "<quiz title> Quiz Student Analysis Report.csv" and
// replaces characters such as quotes with "_".
export function quizTitleFromFileName(name) {
  return (name || 'Quiz')
    .replace(/\.csv$/i, '')
    .replace(/\s*(Quiz\s+)?Student Analysis Report$/i, '')
    .replace(/_([^_]+)_/g, '“$1”')
    .trim() || 'Quiz';
}

// Parses a Student Analysis report. Each question has two columns: the
// answer (header "<question id>: <question text>") and the points earned
// (header: the question's maximum points). Throws on any other CSV.
export function parseStudentAnalysis(text, fileName = '') {
  const rows = parseCsv(text);
  if (!rows.length) throw new Error('The file is empty.');
  const head = rows[0].map((x) => x.trim());
  const col = (name) => head.indexOf(name);
  const iName = col('name');
  const iId = col('id');
  if (iName < 0 || iId < 0 || col('score') < 0) {
    throw new Error('This does not look like a Canvas Student Analysis report (no name, id and score columns). '
      + 'In Canvas, open the quiz, choose Quiz Statistics and download the Student Analysis.');
  }
  const questions = [];
  for (let i = 0; i < head.length - 1; i++) {
    const m = /^(\d+):\s*([\s\S]*)$/.exec(head[i]);
    if (!m || num(head[i + 1]) === null) continue;
    questions.push({ id: m[1], text: m[2].trim(), max: num(head[i + 1]), answerCol: i, pointsCol: i + 1 });
    i++;
  }
  const at = (r, name) => { const i = col(name); return i < 0 ? '' : (r[i] ?? '').trim(); };
  const attempts = rows.slice(1).filter((r) => (r[iId] ?? '').trim()).map((r) => ({
    id: r[iId].trim(),
    name: (r[iName] ?? '').trim() || r[iId].trim(),
    sisId: at(r, 'sis_id'),
    section: at(r, 'section'),
    submitted: at(r, 'submitted'),
    attempt: num(at(r, 'attempt')),
    answers: questions.map((q) => ({ text: (r[q.answerCol] ?? '').trim(), points: num(r[q.pointsCol]) })),
    correct: num(at(r, 'n correct')),
    incorrect: num(at(r, 'n incorrect')),
    score: num(at(r, 'score')),
  }));
  const maxScore = questions.reduce((s, q) => s + (q.max || 0), 0);
  return {
    key: fileName || 'quiz',
    title: quizTitleFromFileName(fileName),
    fileName,
    questions: questions.map(({ id, text, max }) => ({ id, text, max })),
    attempts,
    maxScore,
  };
}

// One result per student. A report can list several attempts per student:
// 'highest' keeps the best score (Canvas's default), 'latest' the last one.
export function keptResults(quiz, policy = 'highest') {
  const by = new Map();
  for (const a of quiz.attempts) {
    const list = by.get(a.id) || [];
    list.push(a);
    by.set(a.id, list);
  }
  const out = new Map();
  for (const [id, list] of by) {
    const pick = policy === 'latest'
      ? list.reduce((b, a) => ((a.attempt ?? 0) > (b.attempt ?? 0) || ((a.attempt ?? 0) === (b.attempt ?? 0) && a.submitted > b.submitted) ? a : b))
      : list.reduce((b, a) => ((a.score ?? -Infinity) > (b.score ?? -Infinity) ? a : b));
    out.set(id, { ...pick, attemptCount: list.length });
  }
  return out;
}

// Average, lowest and highest score of a set of results, and per question
// the share of the available points earned (0–1). Missing values are skipped.
export function stats(results, questions) {
  const scores = results.map((r) => r.score).filter((v) => v !== null);
  const avg = (list) => (list.length ? list.reduce((s, v) => s + v, 0) / list.length : null);
  return {
    n: results.length,
    avg: avg(scores),
    min: scores.length ? Math.min(...scores) : null,
    max: scores.length ? Math.max(...scores) : null,
    perQuestion: questions.map((q, i) => {
      if (!q.max) return null;
      const pts = results.map((r) => r.answers[i] && r.answers[i].points).filter((v) => v !== null && v !== undefined);
      return pts.length ? avg(pts) / q.max : null;
    }),
  };
}

/* ---- groups ---- */

// { groups: [name, …] in display order, members: { studentId: groupName },
//   names: { studentId: student name } } (names of members, for display when
//   the student has no results in the loaded quizzes)
export function emptyGroups() { return { groups: [], members: {}, names: {} }; }

export function normalizeGroups(g) {
  const groups = Array.isArray(g && g.groups) ? [...new Set(g.groups.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()))] : [];
  const members = {};
  const names = {};
  if (g && g.members && typeof g.members === 'object') {
    for (const [id, name] of Object.entries(g.members)) if (typeof name === 'string' && groups.includes(name)) members[id] = name;
  }
  if (g && g.names && typeof g.names === 'object') {
    for (const [id, name] of Object.entries(g.names)) if (members[id] && typeof name === 'string') names[id] = name;
  }
  return { groups, members, names };
}

// Reads group membership from a CSV: a Canvas group set export
// (canvas_user_id, group_name, …) or a simple list with a student column
// (id, or name) and a group column. Students are matched to the roster
// (id -> name) by id first, then by name. Rows with an id are always kept.
// Returns the groups found, the members and the name-only rows that matched
// no student.
export function parseGroupCsv(text, roster) {
  const rows = parseCsv(text);
  if (!rows.length) throw new Error('The file is empty.');
  const head = rows[0].map((x) => x.trim().toLowerCase());
  const find = (...names) => names.map((n) => head.indexOf(n)).find((i) => i >= 0) ?? -1;
  const iGroup = find('group_name', 'group', 'group name', 'team', 'team name');
  const iId = find('canvas_user_id', 'id', 'user_id', 'student id', 'student_id');
  const iName = find('name', 'student', 'student name', 'sortable_name');
  if (iGroup < 0 || (iId < 0 && iName < 0)) {
    throw new Error('Expected a group column (group_name or group) and a student column (canvas_user_id, id or name).');
  }
  const byName = new Map();
  for (const [id, name] of roster) byName.set(name.trim().toLowerCase(), id);
  const groups = [];
  const members = {};
  const names = {};
  const unmatched = [];
  for (const r of rows.slice(1)) {
    const group = (r[iGroup] ?? '').trim();
    if (!group) continue;
    if (!groups.includes(group)) groups.push(group);
    const id = iId >= 0 ? (r[iId] ?? '').trim() : '';
    const name = iName >= 0 ? (r[iName] ?? '').trim() : '';
    if (!id && !name) continue; // a group without members
    // By id when the student has results, else by name; an unknown id is kept
    // too (the student may be in a quiz loaded later).
    const match = (id && roster.has(id) && id) || (name && byName.get(name.toLowerCase())) || id || null;
    if (match) { members[match] = group; names[match] = roster.get(match) || name || match; }
    else unmatched.push(name || id);
  }
  return { groups, members, names, unmatched };
}

function csvField(v) {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Writes the groups as a CSV that parseGroupCsv reads back.
export function groupsToCsv(groups, roster) {
  const lines = [['name', 'id', 'group']];
  for (const group of groups.groups) {
    const ids = Object.keys(groups.members).filter((id) => groups.members[id] === group);
    if (!ids.length) lines.push(['', '', group]);
    for (const id of ids) lines.push([roster.get(id) || groups.names[id] || '', id, group]);
  }
  return lines.map((l) => l.map(csvField).join(',')).join('\r\n') + '\r\n';
}
