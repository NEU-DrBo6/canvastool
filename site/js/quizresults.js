// Quiz analysis: reads Canvas "Student Analysis" reports (CSV) and
// works out per-group statistics. Groups are not in Canvas exports or reports,
// so they are defined in the browser (or imported from a CSV) and only the
// student id -> group name mapping is kept, in localStorage.

import { decodeEntities } from './util.js';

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

// Answers to open questions can hold HTML (essay answers) or plain text with
// line breaks. Returns plain text with paragraphs, line breaks and list
// items kept as line breaks; never HTML. A link on words keeps its address:
// <a href="https://x.org">my game</a> becomes "my game (https://x.org)".
export function answerText(s) {
  if (!s) return '';
  let t = String(s);
  if (/<\/?[a-z][^>]*>/i.test(t)) {
    t = t.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/<a\b[^>]*?\bhref\s*=\s*(["'])\s*(https?:\/\/[^"']+?)\s*\1[^>]*>([\s\S]*?)<\/a>/gi, (m, quote, href, inner) => {
        const words = inner.replace(/<[^>]+>/g, '').trim();
        const url = decodeEntities(href);
        return !words || decodeEntities(words) === url ? href : `${words} (${href})`;
      })
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<li[^>]*>/gi, '\n• ')
      .replace(/<\/(p|div|h[1-6]|tr|blockquote|pre|ul|ol)>/gi, '\n')
      .replace(/<[^>]+>/g, '');
  }
  return decodeEntities(t)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Splits answer text into plain text and web addresses, for showing links:
// [{ text }, { url }, …]. Only http and https addresses count. Punctuation
// at the end ("see https://x.org." or "(https://x.org)") is not part of it.
export function linkParts(text) {
  const out = [];
  const re = /https?:\/\/[^\s<>"'`]+/gi;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let url = m[0];
    while (/[.,;:!?'"\]]$/.test(url) || (url.endsWith(')') && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length)) url = url.slice(0, -1);
    let ok = false;
    try { ok = /^https?:$/.test(new URL(url).protocol); } catch { ok = false; }
    if (!ok) continue;
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    out.push({ url });
    last = m.index + url.length;
    re.lastIndex = last;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

// "2026-10-19 18:43:10 UTC" (or ISO) -> Date, or null.
export function parseSubmitted(s) {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?\s*(UTC|Z)?/.exec(s.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)));
  return Number.isNaN(d.getTime()) ? null : d;
}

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
  if (iName < 0 || iId < 0 || !head.some((x) => /^\d+:/.test(x))) {
    throw new Error('This does not look like a Canvas Student Analysis report (no name, id and question columns). '
      + 'In Canvas, open the quiz, choose Quiz Statistics and download the Student Analysis.');
  }
  // A question's answer column may be followed by its points column (header:
  // the maximum points). Surveys can leave the points column out.
  const questions = [];
  for (let i = 0; i < head.length; i++) {
    const m = /^(\d+):\s*([\s\S]*)$/.exec(head[i]);
    if (!m) continue;
    const hasPoints = i + 1 < head.length && num(head[i + 1]) !== null && !/^\d+:/.test(head[i + 1]);
    questions.push({ id: m[1], text: answerText(m[2]), max: hasPoints ? num(head[i + 1]) : null, answerCol: i, pointsCol: hasPoints ? i + 1 : -1 });
    if (hasPoints) i++;
  }
  const at = (r, name) => { const i = col(name); return i < 0 ? '' : (r[i] ?? '').trim(); };
  const attempts = rows.slice(1).filter((r) => (r[iId] ?? '').trim()).map((r) => ({
    id: r[iId].trim(),
    name: (r[iName] ?? '').trim() || r[iId].trim(),
    sisId: at(r, 'sis_id'),
    section: at(r, 'section'),
    submitted: at(r, 'submitted'),
    attempt: num(at(r, 'attempt')),
    answers: questions.map((q) => ({ text: answerText(r[q.answerCol]), points: q.pointsCol < 0 ? null : num(r[q.pointsCol]) })),
    correct: num(at(r, 'n correct')),
    incorrect: num(at(r, 'n incorrect')),
    score: num(at(r, 'score')),
  }));
  const maxScore = questions.reduce((s, q) => s + (q.max || 0), 0);
  // When the results are from: the middle submission (a survey can be
  // answered over several days), and the first and last.
  const times = attempts.map((a) => parseSubmitted(a.submitted)).filter(Boolean).sort((a, b) => a - b);
  return {
    key: fileName || 'quiz',
    title: quizTitleFromFileName(fileName),
    fileName,
    questions: questions.map(({ id, text, max }) => ({ id, text, max })),
    attempts,
    maxScore,
    date: times.length ? times[Math.floor((times.length - 1) / 2)] : null,
    first: times[0] || null,
    last: times[times.length - 1] || null,
  };
}

// Each student's attempts in a report, first to last (by attempt number,
// then submission time).
export function attemptsByStudent(quiz) {
  const by = new Map();
  for (const a of quiz.attempts) {
    const list = by.get(a.id) || [];
    list.push(a);
    by.set(a.id, list);
  }
  for (const list of by.values()) {
    list.sort((a, b) => (a.attempt ?? 0) - (b.attempt ?? 0) || a.submitted.localeCompare(b.submitted));
  }
  return by;
}

// One result per student. A report can list several attempts per student:
// 'latest' keeps the last one (the default), 'first' the first one,
// 'highest' the best score. Each result gets attemptCount (how many the
// student made) and attemptNo (which one this is, 1-based).
export function keptResults(quiz, policy = 'latest') {
  const out = new Map();
  for (const [id, list] of attemptsByStudent(quiz)) {
    let i = list.length - 1;
    if (policy === 'first') i = 0;
    else if (policy === 'highest') i = list.reduce((b, a, j) => ((a.score ?? -Infinity) > (list[b].score ?? -Infinity) ? j : b), 0);
    out.set(id, { ...list[i], attemptCount: list.length, attemptNo: i + 1 });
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

// Lines up several reports (from different dates, or copies of the same
// survey) question by question. Questions are matched on their text, so a
// copied survey with new question ids still lines up; a question only in
// some reports is blank in the others. Reports are ordered by date.
// Returns { reports, questions: [{ key, text, max, at: Map(report key -> index) }] }.
export function lineUp(quizzes) {
  const reports = [...quizzes].sort((a, b) => (a.date ? a.date.getTime() : Infinity) - (b.date ? b.date.getTime() : Infinity) || a.key.localeCompare(b.key));
  const questions = [];
  const byKey = new Map();
  for (const r of reports) {
    const seen = new Set();
    r.questions.forEach((q, i) => {
      let key = q.text.toLowerCase().replace(/\s+/g, ' ').trim() || 'id:' + q.id;
      // The same text twice in one report: keep them apart.
      while (seen.has(key)) key += ' ·';
      seen.add(key);
      let entry = byKey.get(key);
      if (!entry) {
        entry = { key, text: q.text, max: q.max, at: new Map() };
        byKey.set(key, entry);
        questions.push(entry);
      }
      if (entry.max === null) entry.max = q.max;
      entry.at.set(r.key, i);
    });
  }
  return { reports, questions };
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
