// "Quiz Results by Group" view: Canvas Student Analysis reports, sorted by
// groups that come from a Canvas group set export or are defined here.
// Reports are read in the browser and kept in memory only; the groups
// (student id -> group name, and member names) are kept in localStorage.

import { h, clear, toast, downloadBlob, dropZone, splitLayout } from './dom.js';
import { confirmDialog } from './widgets.js';
import {
  parseCsv, parseStudentAnalysis, keptResults, stats,
  emptyGroups, normalizeGroups, parseGroupCsv, groupsToCsv,
} from '../quizresults.js';

const STORE = 'canvastool.quizGroups';
const UNASSIGNED = 'Not in a group';
const byText = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

function loadGroups() {
  try { return normalizeGroups(JSON.parse(localStorage.getItem(STORE) || 'null')); } catch { return emptyGroups(); }
}

// A group set export has a group column; a Student Analysis report does not.
function isGroupCsv(text) {
  const head = (parseCsv(text.slice(0, 4000))[0] || []).map((x) => x.trim().toLowerCase());
  return ['group_name', 'group', 'group name', 'team', 'team name'].some((n) => head.includes(n)) && !head.includes('score');
}

const pct = (v) => (v === null || v === undefined ? '—' : `${Math.round(v * 100)}%`);
const fmt = (v) => (v === null || v === undefined ? '—' : String(Number.isInteger(v) ? v : +v.toFixed(2)));
const band = (v) => (v === null || v === undefined ? 'na' : v >= 0.8 ? 'hi' : v >= 0.5 ? 'mid' : 'lo');

export class QuizGroupsView {
  constructor(root) {
    this.root = root;
    this.quizzes = [];          // parsed reports, see parseStudentAnalysis
    this.groups = loadGroups();
    this.view = null;           // a quiz key, or 'all'
    this.policy = 'highest';    // which attempt counts: 'highest' or 'latest'
    this.sort = 'name';         // groups by 'name' or by 'avg' (best first)
    this.render();
  }

  save() {
    try { localStorage.setItem(STORE, JSON.stringify(this.groups)); } catch { toast('The groups could not be saved in this browser.', 'warn'); }
  }

  // Every student with a result, id -> name.
  roster() {
    const out = new Map();
    for (const q of this.quizzes) for (const a of q.attempts) out.set(a.id, a.name);
    return out;
  }

  nameOf(id, roster = this.roster()) { return roster.get(id) || this.groups.names[id] || id; }

  async addFiles(files) {
    for (const f of files) {
      try {
        const text = await f.text();
        if (isGroupCsv(text)) await this.importGroups(text, f.name);
        else {
          const quiz = parseStudentAnalysis(text, f.name);
          const i = this.quizzes.findIndex((q) => q.key === quiz.key);
          if (i >= 0) this.quizzes[i] = quiz; else this.quizzes.push(quiz);
          this.view = quiz.key;
        }
      } catch (e) {
        console.error(e);
        toast(`${f.name}: ${e.message || e}`, 'error');
      }
    }
    this.render();
  }

  async importGroups(text, fileName) {
    const res = parseGroupCsv(text, this.roster());
    if (Object.keys(this.groups.members).length || this.groups.groups.length) {
      const ok = await confirmDialog('Replace the groups?',
        `${fileName} has ${res.groups.length} group${res.groups.length === 1 ? '' : 's'} with ${Object.keys(res.members).length} students. Importing it replaces the groups you have now.`, 'Replace');
      if (!ok) return;
    }
    this.groups = normalizeGroups(res);
    this.save();
    toast(`Imported ${res.groups.length} groups from ${fileName}.`);
    if (res.unmatched.length) toast(`No student found for: ${res.unmatched.join(', ')}`, 'warn');
  }

  pickFiles() {
    const input = h('input', { type: 'file', accept: '.csv,text/csv', multiple: true });
    input.addEventListener('change', () => this.addFiles([...input.files]));
    input.click();
  }

  render() {
    clear(this.root);
    if (!this.quizzes.length) this.renderStart();
    else this.renderWorkspace();
  }

  renderStart() {
    const n = this.groups.groups.length;
    this.root.append(h('div', { class: 'start start-compare' },
      h('div', { class: 'start-text' },
        h('h1', {}, 'Quiz results by group'),
        h('p', {}, 'See how each group did on a quiz: every member’s score and points per question, and the group’s average next to the class.'),
        h('p', {}, 'You need two CSV files from Canvas:'),
        h('ol', { class: 'qg-steps' },
          h('li', {}, h('strong', {}, 'Quiz results: '), 'Quizzes → select the quiz → ', h('strong', {}, 'Quiz Statistics'),
            ' (under Related Items) → ', h('strong', {}, 'Student Analysis'), '. Add as many quizzes as you like.'),
          h('li', {}, h('strong', {}, 'Groups: '), 'People → select the group set’s tab → the three dots (⋮) next to the ',
            h('strong', {}, '+ Import'), ' and ', h('strong', {}, '+ Group'), ' buttons → ', h('strong', {}, 'Download Group Category Roster CSV'), '.')),
        h('p', {}, 'No group export? Create groups here and assign the students yourself.'),
        h('p', { class: 'muted small' }, 'The files are read in your browser and never uploaded. Quiz results are forgotten when you close the tab; '
          + 'the groups are remembered in this browser until you clear them.')),
      dropZone({
        title: 'Open quiz results and groups', accept: '.csv,text/csv', multiple: true,
        hint: 'Drop Student Analysis reports and a group set export (.csv) here, or click to choose files.',
        onFile: (f) => this.addFiles([f]),
      }),
      n ? h('p', { class: 'muted small' }, `${n} group${n === 1 ? '' : 's'} remembered from last time (${Object.keys(this.groups.members).length} students). `,
        h('button', { type: 'button', class: 'linklike', onclick: () => this.clearGroups() }, 'Clear them')) : null));
  }

  async clearGroups() {
    if (!(await confirmDialog('Clear all groups?', 'This removes every group and assignment from this browser.', 'Clear'))) return;
    this.groups = emptyGroups();
    this.save();
    this.render();
  }

  renderWorkspace() {
    if (this.view !== 'all' && !this.quizzes.some((q) => q.key === this.view)) this.view = this.quizzes[0].key;
    const bar = h('div', { class: 'ws-bar' },
      h('div', { class: 'ws-title' },
        h('div', { class: 'ws-course' }, 'Quiz results by group'),
        h('div', { class: 'ws-file muted' }, this.quizzes.map((q) => q.fileName).join(' · '))),
      h('button', { type: 'button', class: 'btn', onclick: () => this.pickFiles(), title: 'Add Student Analysis reports or a group set export' }, 'Add files…'),
      h('button', { type: 'button', class: 'btn btn-ghost', title: 'Close the quiz results (the groups are kept)', onclick: () => { this.quizzes = []; this.render(); } }, 'Close'));
    this.sidebar = h('aside', { class: 'sidebar qg-side' });
    this.pane = h('section', { class: 'pane' });
    this.root.append(bar, splitLayout(this.sidebar, this.pane));
    this.renderSidebar();
    this.renderPane();
  }

  /* ---- groups (sidebar) ---- */

  setMember(id, group) {
    if (group) { this.groups.members[id] = group; this.groups.names[id] = this.nameOf(id); } else { delete this.groups.members[id]; delete this.groups.names[id]; }
    this.save();
    this.renderSidebar();
    this.renderPane();
  }

  addGroup(name) {
    name = name.trim();
    if (!name) return;
    if (this.groups.groups.includes(name)) { toast(`There is already a group called “${name}”.`, 'warn'); return; }
    this.groups.groups.push(name);
    this.save();
    this.renderSidebar();
    this.renderPane();
  }

  renameGroup(from, to) {
    to = to.trim();
    if (!to || to === from) return;
    if (this.groups.groups.includes(to)) { toast(`There is already a group called “${to}”.`, 'warn'); return; }
    this.groups.groups = this.groups.groups.map((g) => (g === from ? to : g));
    for (const [id, g] of Object.entries(this.groups.members)) if (g === from) this.groups.members[id] = to;
    this.save();
  }

  async deleteGroup(name) {
    const n = Object.values(this.groups.members).filter((g) => g === name).length;
    if (n && !(await confirmDialog(`Delete “${name}”?`, `Its ${n} student${n === 1 ? '' : 's'} will no longer be in a group.`, 'Delete'))) return;
    this.groups.groups = this.groups.groups.filter((g) => g !== name);
    for (const [id, g] of Object.entries(this.groups.members)) if (g === name) { delete this.groups.members[id]; delete this.groups.names[id]; }
    this.save();
    this.renderSidebar();
    this.renderPane();
  }

  renderSidebar() {
    const side = clear(this.sidebar);
    const roster = this.roster();
    const newName = h('input', { type: 'text', class: 'input', placeholder: 'New group name', 'aria-label': 'New group name' });
    const add = () => { this.addGroup(newName.value); newName.value = ''; };
    newName.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    side.append(
      h('div', { class: 'qg-side-head' }, h('h2', {}, 'Groups'),
        h('button', { type: 'button', class: 'btn btn-sm', title: 'Import a Group Category Roster CSV (People → group set → ⋮ → Download Group Category Roster CSV)', onclick: () => this.pickFiles() }, 'Import'),
        h('button', {
          type: 'button', class: 'btn btn-sm', title: 'Download the groups as a CSV', disabled: !this.groups.groups.length,
          onclick: () => downloadBlob(new Blob([groupsToCsv(this.groups, roster)], { type: 'text/csv' }), 'groups.csv'),
        }, 'Export'),
        h('button', { type: 'button', class: 'btn btn-sm btn-ghost', disabled: !this.groups.groups.length, onclick: () => this.clearGroups() }, 'Clear')),
      h('div', { class: 'qg-add' }, newName, h('button', { type: 'button', class: 'btn btn-sm', onclick: add }, 'Add')));

    const list = h('div', { class: 'outline qg-list' });
    const options = (current) => [h('option', { value: '', selected: !current }, '— no group —'),
      ...this.groups.groups.map((g) => h('option', { value: g, selected: g === current }, g))];
    const studentRow = (id, group) => {
      const select = h('select', { class: 'qg-select', 'aria-label': `Group for ${this.nameOf(id, roster)}` }, options(group));
      select.addEventListener('change', () => this.setMember(id, select.value));
      const has = roster.has(id);
      return h('div', { class: 'qg-student' + (has ? '' : ' qg-absent'), title: has ? null : 'No results in the loaded quizzes' },
        h('span', { class: 'qg-name' }, this.nameOf(id, roster)), select);
    };
    const sortIds = (ids) => ids.sort((a, b) => byText(this.nameOf(a, roster), this.nameOf(b, roster)));

    const unassigned = sortIds([...roster.keys()].filter((id) => !this.groups.members[id]));
    if (unassigned.length) {
      list.append(h('details', { class: 'ol-module', open: true },
        h('summary', {}, `${UNASSIGNED} (${unassigned.length})`), unassigned.map((id) => studentRow(id, ''))));
    }
    for (const g of this.groups.groups) {
      const ids = sortIds(Object.keys(this.groups.members).filter((id) => this.groups.members[id] === g));
      const label = h('span', { class: 'qg-gname' }, `${g} (${ids.length})`);
      const rename = (e) => {
        e.preventDefault();
        const input = h('input', { type: 'text', class: 'input qg-rename', value: g, 'aria-label': `Rename ${g}` });
        const done = (commit) => { if (commit) this.renameGroup(g, input.value); this.renderSidebar(); this.renderPane(); };
        input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); done(true); } else if (ev.key === 'Escape') done(false); ev.stopPropagation(); });
        input.addEventListener('blur', () => done(true));
        input.addEventListener('click', (ev) => ev.preventDefault());
        label.replaceWith(input);
        input.focus();
        input.select();
      };
      list.append(h('details', { class: 'ol-module', open: true },
        h('summary', { class: 'qg-summary' }, label,
          h('button', { type: 'button', class: 'ol-mod-edit', title: 'Rename group', 'aria-label': `Rename ${g}`, onclick: rename }, '✎'),
          h('button', { type: 'button', class: 'ol-mod-edit', title: 'Delete group', 'aria-label': `Delete ${g}`, onclick: (e) => { e.preventDefault(); this.deleteGroup(g); } }, '×')),
        ids.length ? ids.map((id) => studentRow(id, g)) : h('p', { class: 'muted small pad' }, 'No students yet. Pick this group next to a student’s name.')));
    }
    if (!this.groups.groups.length) {
      list.append(h('p', { class: 'muted small pad' }, 'No groups yet. Import the Group Category Roster CSV from Canvas (People → select the group set → ⋮ next to + Import and + Group → Download Group Category Roster CSV), or add groups above and pick one next to each student.'));
    }
    side.append(list);
  }

  /* ---- results (pane) ---- */

  // Groups in display order: [name, ids]; students without a group last.
  groupRows(ids) {
    const rows = this.groups.groups.map((g) => [g, ids.filter((id) => this.groups.members[id] === g)]);
    const rest = ids.filter((id) => !this.groups.members[id] || !this.groups.groups.includes(this.groups.members[id]));
    if (rest.length) rows.push([UNASSIGNED, rest]);
    return rows;
  }

  renderPane() {
    const pane = clear(this.pane);
    const seg = h('div', { class: 'seg qg-seg', role: 'tablist', 'aria-label': 'Quiz' },
      [...this.quizzes.map((q) => [q.key, q.title]), ...(this.quizzes.length > 1 ? [['all', 'All quizzes']] : [])].map(([key, label]) =>
        h('button', {
          type: 'button', role: 'tab', class: 'seg-btn', 'aria-selected': String(this.view === key), title: label,
          onclick: () => { this.view = key; this.renderPane(); },
        }, label)));
    const policy = h('select', { class: 'qg-select', 'aria-label': 'Attempt that counts' },
      h('option', { value: 'highest', selected: this.policy === 'highest' }, 'Highest attempt'),
      h('option', { value: 'latest', selected: this.policy === 'latest' }, 'Latest attempt'));
    policy.addEventListener('change', () => { this.policy = policy.value; this.renderPane(); });
    const sort = h('select', { class: 'qg-select', 'aria-label': 'Sort groups' },
      h('option', { value: 'name', selected: this.sort === 'name' }, 'Groups by name'),
      h('option', { value: 'avg', selected: this.sort === 'avg' }, 'Groups by average'));
    sort.addEventListener('change', () => { this.sort = sort.value; this.renderPane(); });
    pane.append(h('div', { class: 'qg-toolbar' }, seg, h('label', { class: 'small' }, 'Counts: ', policy), h('label', { class: 'small' }, 'Sort: ', sort)));
    if (this.view === 'all') this.renderAll(pane);
    else this.renderQuiz(pane, this.quizzes.find((q) => q.key === this.view));
  }

  sortRows(rows, avgOf) {
    const named = rows.filter(([g]) => g !== UNASSIGNED);
    const rest = rows.filter(([g]) => g === UNASSIGNED);
    if (this.sort === 'avg') named.sort((a, b) => (avgOf(b) ?? -Infinity) - (avgOf(a) ?? -Infinity) || byText(a[0], b[0]));
    else named.sort((a, b) => byText(a[0], b[0]));
    return [...named, ...rest];
  }

  renderQuiz(pane, quiz) {
    const kept = keptResults(quiz, this.policy);
    const roster = this.roster();
    const qs = quiz.questions;
    const all = [...kept.values()];
    const cls = stats(all, qs);
    const max = quiz.maxScore;
    const ofMax = (v) => (v === null ? '—' : `${fmt(v)} / ${fmt(max)}`);
    const rows = this.sortRows(this.groupRows([...kept.keys()]).map(([g, ids]) => [g, ids, stats(ids.map((id) => kept.get(id)), qs)]),
      ([, , s]) => s.avg);
    const multi = all.some((r) => r.attemptCount > 1);

    pane.append(h('h2', { class: 'item-title' }, quiz.title),
      h('p', { class: 'muted small' }, `${cls.n} student${cls.n === 1 ? '' : 's'} · ${qs.length} question${qs.length === 1 ? '' : 's'} · `
        + `class average ${ofMax(cls.avg)}${max && cls.avg !== null ? ` (${pct(cls.avg / max)})` : ''} · lowest ${fmt(cls.min)} · highest ${fmt(cls.max)}`
        + (multi ? ` · some students made several attempts; the ${this.policy} one counts` : '')));
    if (!this.groups.groups.length) {
      pane.append(h('p', { class: 'note' }, 'No groups yet. To see the results by group, import the Group Category Roster CSV (People → select the group set → ⋮ → Download Group Category Roster CSV), or create groups in the sidebar.'));
    }

    // Groups side by side: averages and the share of points earned per question.
    const qHead = qs.map((q, i) => h('th', { scope: 'col', class: 'num', title: `${q.text} (${fmt(q.max)} pt${q.max === 1 ? '' : 's'})` }, `Q${i + 1}`));
    const summaryRow = (label, s, strong) => h('tr', { class: strong ? 'qg-class' : null },
      h('th', { scope: 'row' }, label), h('td', { class: 'num' }, String(s.n)),
      h('td', { class: 'num' }, s.avg === null ? '—' : `${fmt(s.avg)}${max ? ` (${pct(s.avg / max)})` : ''}`),
      h('td', { class: 'num' }, fmt(s.min)), h('td', { class: 'num' }, fmt(s.max)),
      s.perQuestion.map((v) => h('td', { class: `num qg-cell qg-${band(v)}` }, pct(v))));
    pane.append(h('h3', { class: 'section-head' }, 'Groups compared'),
      h('div', { class: 'rubric-wrap' }, h('table', { class: 'grading qg-table' },
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Group'), h('th', { scope: 'col', class: 'num' }, 'Students'),
          h('th', { scope: 'col', class: 'num' }, 'Average'), h('th', { scope: 'col', class: 'num' }, 'Lowest'), h('th', { scope: 'col', class: 'num' }, 'Highest'), qHead)),
        h('tbody', {}, rows.map(([g, , s]) => summaryRow(g, s))),
        h('tfoot', {}, summaryRow('Class', cls, true)))),
      h('p', { class: 'muted small' }, 'Per question: the share of the available points the group earned. Hover a question number to read it.'));

    // Each group's members.
    for (const [g, ids, s] of rows) {
      const missing = g === UNASSIGNED ? [] : Object.keys(this.groups.members).filter((id) => this.groups.members[id] === g && !kept.has(id));
      const box = h('details', { class: 'rubric-box', open: true },
        h('summary', {}, `${g} · ${ids.length} student${ids.length === 1 ? '' : 's'} · average ${ofMax(s.avg)}`));
      if (ids.length) {
        const sorted = [...ids].sort((a, b) => byText(this.nameOf(a, roster), this.nameOf(b, roster)));
        box.append(h('div', { class: 'rubric-wrap' }, h('table', { class: 'grading qg-table' },
          h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Student'), qHead.map((x) => x.cloneNode(true)), h('th', { scope: 'col', class: 'num' }, 'Score'))),
          h('tbody', {}, sorted.map((id) => {
            const r = kept.get(id);
            return h('tr', {},
              h('th', { scope: 'row' }, r.name, r.attemptCount > 1 ? h('span', { class: 'muted small' }, ` · ${r.attemptCount} attempts`) : null),
              r.answers.map((a, i) => {
                const v = a.points === null || !qs[i].max ? null : a.points / qs[i].max;
                return h('td', { class: `num qg-cell qg-${band(v)}`, title: a.text ? `Answer: ${a.text}` : 'No answer' }, fmt(a.points));
              }),
              h('td', { class: 'num' }, h('strong', {}, fmt(r.score))));
          })),
          h('tfoot', {}, h('tr', {}, h('th', { scope: 'row' }, 'Group average'),
            s.perQuestion.map((v) => h('td', { class: 'num' }, pct(v))), h('td', { class: 'num' }, fmt(s.avg)))))));
      }
      if (missing.length) {
        box.append(h('p', { class: 'muted small' }, 'No results for: ', missing.map((id) => this.nameOf(id, roster)).sort(byText).join(', ')));
      }
      pane.append(box);
    }

    pane.append(h('details', { class: 'rubric-box' }, h('summary', {}, `Questions (${qs.length})`),
      h('ol', { class: 'qg-questions' }, qs.map((q, i) => h('li', {}, q.text,
        h('span', { class: 'muted small' }, ` · ${fmt(q.max)} pt${q.max === 1 ? '' : 's'} · class ${pct(cls.perQuestion[i])}`))))));
  }

  // Several quizzes: each group's average per quiz, as a share of the maximum score.
  renderAll(pane) {
    const roster = this.roster();
    const per = this.quizzes.map((q) => ({ q, kept: keptResults(q, this.policy) }));
    const share = (results, q) => {
      const s = stats(results, q.questions);
      return s.avg === null || !q.maxScore ? null : s.avg / q.maxScore;
    };
    const mean = (list) => { const v = list.filter((x) => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    const line = (ids) => {
      const cells = per.map(({ q, kept }) => share(ids.filter((id) => kept.has(id)).map((id) => kept.get(id)), q));
      return { cells, overall: mean(cells) };
    };
    const rows = this.sortRows(this.groupRows([...roster.keys()]).map(([g, ids]) => [g, ids, line(ids)]), ([, , l]) => l.overall);
    const cls = line([...roster.keys()]);
    const cells = (l) => [...l.cells.map((v) => h('td', { class: `num qg-cell qg-${band(v)}` }, pct(v))), h('td', { class: 'num' }, h('strong', {}, pct(l.overall)))];
    const head = (first) => h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, first), per.map(({ q }) => h('th', { scope: 'col', class: 'num', title: q.title }, q.title)),
      h('th', { scope: 'col', class: 'num' }, 'Overall')));

    pane.append(h('h2', { class: 'item-title' }, 'All quizzes'),
      h('p', { class: 'muted small' }, `${this.quizzes.length} quizzes · ${roster.size} students. Each cell is the average score as a share of the quiz’s maximum; Overall is the mean of those.`),
      h('div', { class: 'rubric-wrap' }, h('table', { class: 'grading qg-table' }, head('Group'),
        h('tbody', {}, rows.map(([g, , l]) => h('tr', {}, h('th', { scope: 'row' }, g), cells(l)))),
        h('tfoot', {}, h('tr', { class: 'qg-class' }, h('th', { scope: 'row' }, 'Class'), cells(cls))))));

    for (const [g, ids] of rows) {
      const sorted = [...ids].sort((a, b) => byText(this.nameOf(a, roster), this.nameOf(b, roster)));
      pane.append(h('details', { class: 'rubric-box' }, h('summary', {}, `${g} (${ids.length})`),
        h('div', { class: 'rubric-wrap' }, h('table', { class: 'grading qg-table' }, head('Student'),
          h('tbody', {}, sorted.map((id) => {
            const l = line([id]);
            return h('tr', {}, h('th', { scope: 'row' }, this.nameOf(id, roster)),
              per.map(({ q, kept }) => {
                const r = kept.get(id);
                const v = r && r.score !== null && q.maxScore ? r.score / q.maxScore : null;
                return h('td', { class: `num qg-cell qg-${band(v)}`, title: r ? `${fmt(r.score)} / ${fmt(q.maxScore)}` : 'No result' }, r ? fmt(r.score) : '—');
              }),
              h('td', { class: 'num' }, h('strong', {}, pct(l.overall))));
          }))))));
    }
  }
}
