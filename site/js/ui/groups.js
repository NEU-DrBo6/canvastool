// "Quiz Analysis" view: Canvas Student Analysis reports, one group at
// a time. Groups come from a Canvas Group Category Roster CSV or are defined
// here. Several reports (results from different dates, or weekly copies of a
// survey) are shown side by side, question by question, so answers to a
// returning question can be compared over time. When students made several
// attempts, the last one counts unless another choice is made.
// Reports are read in the browser and kept in memory only; the groups
// (student id -> group name, and member names) are kept in localStorage.

import { h, clear, toast, downloadBlob, dropZone, splitLayout } from './dom.js';
import { confirmDialog } from './widgets.js';
import {
  parseCsv, parseStudentAnalysis, attemptsByStudent, lineUp, parseSubmitted,
  emptyGroups, normalizeGroups, parseGroupCsv, groupsToCsv,
} from '../quizresults.js';

const STORE = 'canvastool.quizGroups';
const MODE_KEY = 'canvastool.quizGroupsMode';
const UNASSIGNED = 'Not in a group';
const ATTEMPTS = [['latest', 'Last attempt'], ['first', 'First attempt'], ['highest', 'Highest score'], ['all', 'All attempts']];
const byText = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

function loadGroups() {
  try { return normalizeGroups(JSON.parse(localStorage.getItem(STORE) || 'null')); } catch { return emptyGroups(); }
}
function readMode() { try { const v = localStorage.getItem(MODE_KEY); return v === 'q' || v === 'cal' ? v : 'full'; } catch { return 'full'; } }
function writeMode(v) { try { localStorage.setItem(MODE_KEY, v); } catch { /* private mode */ } }

// A group roster has a group column and no question columns.
function isGroupCsv(text) {
  const head = (parseCsv(text.slice(0, 20000))[0] || []).map((x) => x.trim().toLowerCase());
  return ['group_name', 'group', 'group name', 'team', 'team name'].some((n) => head.includes(n)) && !head.some((x) => /^\d+:/.test(x));
}

const fmt = (v) => (v === null || v === undefined ? '—' : String(Number.isInteger(v) ? v : +v.toFixed(2)));
const band = (v) => (v === null || v === undefined ? 'na' : v >= 0.8 ? 'hi' : v >= 0.5 ? 'mid' : 'lo');
const words = (t) => (t ? t.split(/\s+/).filter(Boolean).length : 0);
const longDate = (d) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const shortDate = (d) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
// "Submitted Oct 18, 2026, 6:40 PM" for an answer, or ''.
function submittedText(a) {
  const d = a && parseSubmitted(a.submitted);
  return d ? `Submitted ${d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}` : '';
}

// The attempts that count, from a student's attempts (first to last).
function pick(list, policy) {
  if (!list || !list.length) return [];
  const tag = (a, i) => ({ ...a, attemptNo: i + 1, attemptCount: list.length });
  if (policy === 'all') return list.map(tag);
  if (policy === 'first') return [tag(list[0], 0)];
  if (policy === 'highest') {
    const i = list.reduce((b, a, j) => ((a.score ?? -Infinity) > (list[b].score ?? -Infinity) ? j : b), 0);
    return [tag(list[i], i)];
  }
  return [tag(list[list.length - 1], list.length - 1)];
}

// Text with every case-insensitive match of q wrapped in <mark>.
function highlight(text, q) {
  if (!q) return text;
  const out = [];
  const lower = text.toLowerCase();
  let i = 0;
  for (let j = lower.indexOf(q, i); j >= 0; j = lower.indexOf(q, i)) {
    if (j > i) out.push(text.slice(i, j));
    out.push(h('mark', {}, text.slice(j, j + q.length)));
    i = j + q.length;
  }
  out.push(text.slice(i));
  return out;
}

export class QuizGroupsView {
  constructor(root) {
    this.root = root;
    this.quizzes = [];          // parsed reports, see parseStudentAnalysis
    this.checked = new Set();   // keys of the reports shown (the date checkboxes)
    this.groups = loadGroups();
    this.selected = null;       // the group shown
    this.mode = readMode();     // 'full' questions or compact 'q' view
    this.attempt = 'latest';    // which attempts count, see ATTEMPTS
    this.editing = false;       // the sidebar edits the groups
    this.search = '';
    this.onlyReturning = false;
    this.filter = '';           // the sidebar's student filter
    this.focusStudent = null;   // a student picked from the filter, highlighted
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

  // Reports in date order, with a label for each date checkbox and column.
  reports() {
    const { reports } = lineUp(this.quizzes);
    const time = (d) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    // Labels show only dates (file names are in the tooltip). Two reports from
    // the same day get their time; if that is the same too, a number.
    const make = (fmt) => {
      const base = reports.map((r) => (r.date ? fmt(r.date) : 'No date'));
      const withTime = reports.map((r, i) => (base.filter((b) => b === base[i]).length > 1 && r.date ? `${base[i]}, ${time(r.date)}` : base[i]));
      return withTime.map((l, i) => {
        const same = withTime.map((x, j) => (x === l ? j : -1)).filter((j) => j >= 0);
        return same.length > 1 ? `${l} (${same.indexOf(i) + 1})` : l;
      });
    };
    const labels = make(longDate);
    const shorts = make(shortDate);
    return reports.map((r, i) => ({ report: r, label: labels[i], short: shorts[i] }));
  }

  async addFiles(files) {
    for (const f of files) {
      try {
        const text = await f.text();
        if (isGroupCsv(text)) await this.importGroups(text, f.name);
        else {
          const quiz = parseStudentAnalysis(text, f.name);
          const i = this.quizzes.findIndex((q) => q.key === quiz.key);
          if (i >= 0) this.quizzes[i] = quiz; else this.quizzes.push(quiz);
          this.checked.add(quiz.key);
        }
      } catch (e) {
        console.error(e);
        toast(`${f.name}: ${e.message || e}`, 'error');
      }
    }
    this.render();
  }

  removeReport(key) {
    this.quizzes = this.quizzes.filter((q) => q.key !== key);
    this.checked.delete(key);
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
    this.selected = null;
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
        h('h1', {}, 'Quiz analysis'),
        h('p', {}, 'Read a group’s answers question by question, and follow their progress: open the results of a quiz or survey from several dates and compare them side by side.'),
        h('p', {}, 'You need two kinds of CSV file from Canvas:'),
        h('ol', { class: 'qg-steps' },
          h('li', {}, h('strong', {}, 'Quiz or survey results: '), 'Quizzes → select the quiz → ', h('strong', {}, 'Quiz Statistics'),
            ' (under Related Items) → ', h('strong', {}, 'Student Analysis'), '. Download one for every date you want to compare.'),
          h('li', {}, h('strong', {}, 'Groups: '), 'People → select the group set’s tab → the three dots (⋮) next to the ',
            h('strong', {}, '+ Import'), ' and ', h('strong', {}, '+ Group'), ' buttons → ', h('strong', {}, 'Download Group Category Roster CSV'), '.')),
        h('p', { class: 'muted small' }, 'The files are read in your browser and never uploaded. Results are forgotten when you close the tab; '
          + 'the groups are remembered in this browser until you clear them.')),
      dropZone({
        title: 'Open results and groups', accept: '.csv,text/csv', multiple: true,
        hint: 'Drop Student Analysis reports and a Group Category Roster (.csv) here, or click to choose files.',
        onFile: (f) => this.addFiles([f]),
      }),
      n ? h('p', { class: 'muted small' }, `${n} group${n === 1 ? '' : 's'} remembered from last time (${Object.keys(this.groups.members).length} students). `,
        h('button', { type: 'button', class: 'linklike', onclick: () => this.clearGroups() }, 'Clear them')) : null));
  }

  async clearGroups() {
    if (!(await confirmDialog('Clear all groups?', 'This removes every group and assignment from this browser.', 'Clear'))) return;
    this.groups = emptyGroups();
    this.selected = null;
    this.save();
    this.render();
  }

  renderWorkspace() {
    const bar = h('div', { class: 'ws-bar' },
      h('div', { class: 'ws-title' },
        h('div', { class: 'ws-course' }, 'Quiz analysis'),
        h('div', { class: 'ws-file muted' }, `${this.quizzes.length} report${this.quizzes.length === 1 ? '' : 's'} · ${this.roster().size} students`)),
      h('button', { type: 'button', class: 'btn', onclick: () => this.pickFiles(), title: 'Add Student Analysis reports or a Group Category Roster' }, 'Add files…'),
      h('button', { type: 'button', class: 'btn btn-ghost', title: 'Close the results (the groups are kept)', onclick: () => { this.quizzes = []; this.checked.clear(); this.render(); } }, 'Close'));
    this.sidebar = h('aside', { class: 'sidebar qg-side' });
    this.pane = h('section', { class: 'pane' });
    this.root.append(bar, splitLayout(this.sidebar, this.pane));
    this.refresh();
  }

  refresh() {
    this.renderSidebar();
    this.renderPane();
  }

  // [group name, student ids]: the groups, then students without one.
  groupList(roster = this.roster()) {
    const list = this.groups.groups.map((g) => [g, Object.keys(this.groups.members).filter((id) => this.groups.members[id] === g)]);
    const rest = [...roster.keys()].filter((id) => !this.groups.members[id]);
    if (rest.length) list.push([UNASSIGNED, rest]);
    return list;
  }

  /* ---- sidebar: choose a group, or edit the groups ---- */

  setMember(id, group) {
    if (group) { this.groups.members[id] = group; this.groups.names[id] = this.nameOf(id); } else { delete this.groups.members[id]; delete this.groups.names[id]; }
    this.save();
    this.refresh();
  }

  addGroup(name) {
    name = name.trim();
    if (!name) return;
    if (this.groups.groups.includes(name)) { toast(`There is already a group called “${name}”.`, 'warn'); return; }
    this.groups.groups.push(name);
    this.save();
    this.refresh();
  }

  renameGroup(from, to) {
    to = to.trim();
    if (!to || to === from) return;
    if (this.groups.groups.includes(to)) { toast(`There is already a group called “${to}”.`, 'warn'); return; }
    this.groups.groups = this.groups.groups.map((g) => (g === from ? to : g));
    for (const [id, g] of Object.entries(this.groups.members)) if (g === from) this.groups.members[id] = to;
    if (this.selected === from) this.selected = to;
    this.save();
  }

  async deleteGroup(name) {
    const n = Object.values(this.groups.members).filter((g) => g === name).length;
    if (n && !(await confirmDialog(`Delete “${name}”?`, `Its ${n} student${n === 1 ? '' : 's'} will no longer be in a group.`, 'Delete'))) return;
    this.groups.groups = this.groups.groups.filter((g) => g !== name);
    for (const [id, g] of Object.entries(this.groups.members)) if (g === name) { delete this.groups.members[id]; delete this.groups.names[id]; }
    this.save();
    this.refresh();
  }

  renderSidebar() {
    const side = clear(this.sidebar);
    side.append(h('div', { class: 'qg-side-head' }, h('h2', {}, 'Groups'),
      h('button', { type: 'button', class: 'btn btn-sm' + (this.editing ? ' btn-primary' : ''), onclick: () => { this.editing = !this.editing; this.renderSidebar(); } },
        this.editing ? 'Done' : 'Edit groups')));
    // The filter stays put while the list below it is redrawn, so it keeps focus.
    const filter = h('input', { type: 'search', class: 'input', placeholder: 'Find a student or group…', value: this.filter, 'aria-label': 'Find a student or group' });
    filter.addEventListener('input', () => { this.filter = filter.value; this.renderSideBody(); });
    filter.addEventListener('keydown', (e) => { if (e.key === 'Escape' && filter.value) { e.preventDefault(); filter.value = ''; this.filter = ''; this.renderSideBody(); } });
    this.sideBody = h('div', { class: 'qg-side-body' });
    side.append(filter, this.sideBody);
    this.renderSideBody();
  }

  // Does student id (or group g) match the sidebar filter?
  matcher(roster) {
    const f = this.filter.trim().toLowerCase();
    return {
      f,
      student: (id) => !f || this.nameOf(id, roster).toLowerCase().includes(f),
      group: (g) => !f || g.toLowerCase().includes(f),
    };
  }

  renderSideBody() {
    const body = clear(this.sideBody);
    const roster = this.roster();
    if (this.editing) { this.renderEditor(body, roster); return; }

    const { f, student, group } = this.matcher(roster);
    const list = h('nav', { class: 'outline qg-list', 'aria-label': 'Groups' });
    let any = false;
    for (const [g, ids] of this.groupList(roster)) {
      const hits = f ? ids.filter(student).sort((a, b) => byText(this.nameOf(a, roster), this.nameOf(b, roster))) : [];
      if (f && !group(g) && !hits.length) continue;
      any = true;
      list.append(h('button', {
        type: 'button', class: 'ol-item qg-group' + (this.selected === g ? ' active' : ''),
        onclick: () => { this.selected = g; this.focusStudent = null; this.refresh(); this.pane.scrollTop = 0; },
      }, h('span', { class: 'ol-label' }, g), h('span', { class: 'muted small' }, String(ids.length))));
      // Matching students, under their group: open the group with the student highlighted.
      for (const id of hits) {
        list.append(h('button', {
          type: 'button', class: 'ol-item qg-hit' + (this.selected === g && this.focusStudent === id ? ' active' : ''), style: '--depth:1',
          onclick: () => {
            this.selected = g; this.focusStudent = id; this.refresh();
            const row = this.pane.querySelector('.qg-focus');
            if (row && row.scrollIntoView) row.scrollIntoView({ block: 'center' });
          },
        }, h('span', { class: 'ol-label' }, this.nameOf(id, roster))));
      }
    }
    if (f && !any) list.append(h('p', { class: 'muted small pad' }, 'No student or group matches.'));
    if (!this.groups.groups.length) {
      list.append(h('p', { class: 'muted small pad' }, 'No groups yet. Import the Group Category Roster CSV from Canvas (People → select the group set → ⋮ next to + Import and + Group → Download Group Category Roster CSV), or choose Edit groups to create them.'));
    }
    body.append(list);
  }

  renderEditor(side, roster) {
    const newName = h('input', { type: 'text', class: 'input', placeholder: 'New group name', 'aria-label': 'New group name' });
    const add = () => { this.addGroup(newName.value); newName.value = ''; };
    newName.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    side.append(
      h('div', { class: 'qg-tools' },
        h('button', { type: 'button', class: 'btn btn-sm', title: 'Import a Group Category Roster CSV (People → group set → ⋮ → Download Group Category Roster CSV)', onclick: () => this.pickFiles() }, 'Import'),
        h('button', {
          type: 'button', class: 'btn btn-sm', title: 'Download the groups as a CSV', disabled: !this.groups.groups.length,
          onclick: () => downloadBlob(new Blob([groupsToCsv(this.groups, roster)], { type: 'text/csv' }), 'groups.csv'),
        }, 'Export'),
        h('button', { type: 'button', class: 'btn btn-sm btn-ghost', disabled: !this.groups.groups.length, onclick: () => this.clearGroups() }, 'Clear all')),
      h('div', { class: 'qg-add' }, newName, h('button', { type: 'button', class: 'btn btn-sm', onclick: add }, 'Add')));

    const list = h('div', { class: 'outline qg-list' });
    const options = (current) => [h('option', { value: '', selected: !current }, '— no group —'),
      ...this.groups.groups.map((g) => h('option', { value: g, selected: g === current }, g))];
    const studentRow = (id, group) => {
      const select = h('select', { class: 'qg-select', 'aria-label': `Group for ${this.nameOf(id, roster)}` }, options(group));
      select.addEventListener('change', () => this.setMember(id, select.value));
      const has = roster.has(id);
      return h('div', { class: 'qg-student' + (has ? '' : ' qg-absent'), title: has ? null : 'No results in the loaded reports' },
        h('span', { class: 'qg-name' }, this.nameOf(id, roster)), select);
    };
    const sortIds = (ids) => ids.sort((a, b) => byText(this.nameOf(a, roster), this.nameOf(b, roster)));
    const { f, student, group } = this.matcher(roster);
    let any = false;
    for (const [g, all] of this.groupList(roster)) {
      // Filtered: the matching students, or the whole group when its name matches.
      const ids = f && !group(g) ? all.filter(student) : all;
      if (f && !ids.length && !group(g)) continue;
      any = true;
      if (g === UNASSIGNED) {
        list.append(h('details', { class: 'ol-module', open: true }, h('summary', {}, `${UNASSIGNED} (${ids.length})`), sortIds(ids).map((id) => studentRow(id, ''))));
        continue;
      }
      const label = h('span', { class: 'qg-gname' }, `${g} (${ids.length})`);
      const rename = (e) => {
        e.preventDefault();
        const input = h('input', { type: 'text', class: 'input qg-rename', value: g, 'aria-label': `Rename ${g}` });
        const done = (commit) => { if (commit) this.renameGroup(g, input.value); this.refresh(); };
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
        ids.length ? sortIds(ids).map((id) => studentRow(id, g)) : h('p', { class: 'muted small pad' }, 'No students yet. Pick this group next to a student’s name.')));
    }
    if (f && !any) list.append(h('p', { class: 'muted small pad' }, 'No student or group matches.'));
    if (!this.groups.groups.length) list.append(h('p', { class: 'muted small pad' }, 'Add a group above, then pick it next to each student.'));
    side.append(list);
  }

  /* ---- pane: one group, the checked dates side by side ---- */

  renderPane() {
    const pane = clear(this.pane);
    const roster = this.roster();
    const groups = this.groupList(roster);
    if (!groups.some(([g]) => g === this.selected)) this.selected = groups.length ? groups[0][0] : null;
    const all = this.reports();
    const shown = all.filter((x) => this.checked.has(x.report.key));

    // One checkbox per uploaded file, labelled with its median submission date
    // (which also orders them). Each student's answers sit in their file's
    // column, whatever day they submitted.
    pane.append(h('div', { class: 'qg-dates', role: 'group', 'aria-label': 'Files' },
      h('span', { class: 'qg-dates-label', title: 'One checkbox per uploaded file, labelled and ordered by its median submission date. Hover a file for its name.' }, 'Files'),
      h('span', { class: 'qg-dates-all' },
        h('button', { type: 'button', class: 'linklike small', disabled: this.checked.size === all.length, onclick: () => { for (const x of all) this.checked.add(x.report.key); this.renderPane(); } }, 'All'),
        ' · ',
        h('button', { type: 'button', class: 'linklike small', disabled: !this.checked.size, onclick: () => { this.checked.clear(); this.renderPane(); } }, 'None')),
      all.map(({ report: r, label }) => {
        const box = h('input', { type: 'checkbox', checked: this.checked.has(r.key) });
        box.addEventListener('change', () => { if (box.checked) this.checked.add(r.key); else this.checked.delete(r.key); this.renderPane(); });
        const tip = [r.fileName,
          r.date ? `Median submission: ${longDate(r.date)}` : 'No submission dates in this file',
          r.first && r.last && longDate(r.first) !== longDate(r.last) ? `Submitted ${longDate(r.first)} – ${longDate(r.last)}` : null].filter(Boolean).join('\n');
        return h('span', { class: 'qg-date' + (this.checked.has(r.key) ? ' on' : '') },
          h('label', { title: tip }, box, ' ', label),
          h('button', { type: 'button', class: 'qg-date-x', title: `Remove ${r.fileName}`, 'aria-label': `Remove ${label}`, onclick: () => this.removeReport(r.key) }, '×'));
      })));

    if (!this.selected) {
      pane.append(h('p', { class: 'note' }, 'No groups yet. Import the Group Category Roster CSV, or choose Edit groups in the sidebar.'));
      return;
    }
    if (!shown.length) {
      pane.append(h('p', { class: 'note' }, 'Tick at least one file above.'));
      return;
    }

    // Questions asked on the checked dates, and which of them return.
    const { questions: lined } = lineUp(this.quizzes);
    const keys = new Set(shown.map((x) => x.report.key));
    const questions = lined.map((qn) => ({ ...qn, dates: [...qn.at.keys()].filter((k) => keys.has(k)).length })).filter((qn) => qn.dates);
    const returning = questions.filter((qn) => qn.dates > 1).length;
    const byStudent = new Map(shown.map((x) => [x.report.key, attemptsByStudent(x.report)]));
    const ids = (groups.find(([g]) => g === this.selected) || [null, []])[1]
      .slice().sort((a, b) => byText(this.nameOf(a, roster), this.nameOf(b, roster)));
    const q = this.search.trim().toLowerCase();
    const multiAttempt = ids.some((id) => [...byStudent.values()].some((m) => (m.get(id) || []).length > 1));

    // Toolbar: view, attempts, search, returning questions.
    const seg = h('div', { class: 'seg', role: 'tablist', 'aria-label': 'View' },
      [['full', 'Full questions'], ['q', 'Q view'], ['cal', 'Calendar']].map(([m, label]) => h('button', {
        type: 'button', role: 'tab', class: 'seg-btn', 'aria-selected': String(this.mode === m),
        onclick: () => { this.mode = m; writeMode(m); this.renderPane(); },
      }, label)));
    const attempt = h('select', { class: 'qg-select', 'aria-label': 'Attempts to show' },
      ATTEMPTS.map(([v, label]) => h('option', { value: v, selected: this.attempt === v }, label)));
    attempt.addEventListener('change', () => { this.attempt = attempt.value; this.renderPane(); });
    const search = h('input', { type: 'search', class: 'input qg-search', placeholder: 'Search questions and answers…', value: this.search, 'aria-label': 'Search questions and answers' });
    search.addEventListener('input', () => {
      this.search = search.value;
      const at = search.selectionStart;
      this.renderPane();
      const again = this.pane.querySelector('.qg-search');
      if (again) { again.focus(); again.setSelectionRange(at, at); }
    });
    const ret = h('input', { type: 'checkbox', checked: this.onlyReturning, disabled: !returning });
    ret.addEventListener('change', () => { this.onlyReturning = ret.checked; this.renderPane(); });
    pane.append(h('div', { class: 'qg-toolbar' }, seg,
      h('label', { class: 'small qg-check', title: multiAttempt ? 'Which attempt to show when a student made several' : 'Nobody in this group made more than one attempt' }, 'Show: ', attempt),
      search,
      shown.length > 1 ? h('label', { class: 'small qg-check', title: 'Questions asked on more than one of the checked dates' }, ret, ` Only returning questions (${returning})`) : null));

    const absent = ids.filter((id) => ![...byStudent.values()].some((m) => m.has(id)));
    pane.append(h('h2', { class: 'item-title' }, this.selected),
      h('p', { class: 'muted small' }, `${ids.length} student${ids.length === 1 ? '' : 's'} · ${questions.length} question${questions.length === 1 ? '' : 's'}`
        + (shown.length > 1 ? ` · ${shown.length} dates, ${returning} returning question${returning === 1 ? '' : 's'}` : ` · ${shown[0].label}`)
        + (multiAttempt ? ' · some students made several attempts' : '')
        + (absent.length ? ` · no results on these dates for ${absent.map((id) => this.nameOf(id, roster)).join(', ')}` : '')));
    if (!ids.length) { pane.append(h('p', { class: 'muted' }, 'This group has no students yet.')); return; }

    // The attempts that count for student id on report x: [] when none.
    const results = (x, id) => pick(byStudent.get(x.report.key).get(id), this.attempt);
    // Their answers to question qn: [{ text, points, attemptNo, attemptCount }], or null.
    const answers = (qn, x, id) => {
      const i = qn.at.get(x.report.key);
      const rs = results(x, id);
      if (i === undefined || !rs.length) return null;
      return rs.map((r) => ({ ...r.answers[i], attemptNo: r.attemptNo, attemptCount: r.attemptCount, submitted: r.submitted }));
    };
    let list = this.onlyReturning ? questions.filter((qn) => qn.dates > 1) : questions;
    if (q) {
      list = list.filter((qn) => qn.text.toLowerCase().includes(q)
        || shown.some((x) => ids.some((id) => (answers(qn, x, id) || []).some((a) => a.text.toLowerCase().includes(q)))));
    }
    if (!list.length) { pane.append(h('p', { class: 'muted' }, q ? 'No question or answer matches the search.' : 'No questions to show.')); return; }

    const ctx = { roster, shown, ids, answers, results, q, byStudent, numberOf: new Map(questions.map((qn, i) => [qn.key, i + 1])) };
    if (this.mode === 'q') this.renderQView(pane, list, ctx);
    else if (this.mode === 'cal') this.renderCalendar(pane, list, ctx);
    else this.renderFull(pane, list, ctx);
  }

  // Calendar: each checked file on its median submission date, and per day
  // how many of the group's students submitted. Clicking a file shows that
  // file's answers; clicking a day shows the answers submitted that day.
  renderCalendar(pane, list, ctx) {
    const { shown, ids, roster, byStudent } = ctx;
    const pad = (n) => String(n).padStart(2, '0');
    const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const push = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
    // Every attempt by the group's students, by the local day it was submitted.
    const subs = new Map();
    for (const x of shown) {
      const by = byStudent.get(x.report.key);
      for (const id of ids) {
        const tries = by.get(id) || [];
        tries.forEach((a, i) => {
          const d = parseSubmitted(a.submitted);
          if (d) push(subs, dayKey(d), { x, id, a: { ...a, attemptNo: i + 1, attemptCount: tries.length } });
        });
      }
    }
    const fileDays = new Map();
    for (const x of shown) if (x.report.date) push(fileDays, dayKey(x.report.date), x);

    // What is selected: a file, or a day. Default: the latest file.
    let sel = this.calSel;
    const ok = sel && (sel.type === 'file' ? shown.some((x) => x.report.key === sel.key) : subs.has(sel.day));
    if (!ok) sel = this.calSel = { type: 'file', key: shown[shown.length - 1].report.key };
    const select = (v) => { this.calSel = v; this.renderPane(); };

    const days = [...new Set([...subs.keys(), ...fileDays.keys()])].sort();
    if (days.length) {
      const [y0, m0] = days[0].split('-').map(Number);
      const [y1, m1] = days[days.length - 1].split('-').map(Number);
      const weekdays = [...Array(7)].map((_, i) => new Date(2023, 0, 1 + i).toLocaleDateString(undefined, { weekday: 'short' }));
      const months = h('div', { class: 'qg-cal' });
      for (let y = y0, m = m0; y < y1 || (y === y1 && m <= m1); m === 12 ? (y++, m = 1) : m++) {
        const first = new Date(y, m - 1, 1);
        const cells = [];
        for (let i = 0; i < first.getDay(); i++) cells.push(h('div', { class: 'qg-cal-cell qg-cal-empty' }));
        for (let d = 1; d <= new Date(y, m, 0).getDate(); d++) {
          const k = `${y}-${pad(m)}-${pad(d)}`;
          const files = fileDays.get(k) || [];
          const here = subs.get(k) || [];
          const students = new Set(here.map((e) => e.id)).size;
          const selected = sel.type === 'day' ? sel.day === k : files.some((x) => x.report.key === sel.key);
          const cell = h(here.length ? 'button' : 'div', {
            type: here.length ? 'button' : null,
            class: 'qg-cal-cell' + (here.length ? ' qg-cal-has' : '') + (files.length ? ' qg-cal-file' : '') + (selected ? ' qg-cal-sel' : ''),
            title: here.length ? `${students} student${students === 1 ? '' : 's'} of this group submitted on this day. Click to see those answers.` : null,
            onclick: here.length ? () => select({ type: 'day', day: k }) : null,
          }, h('span', { class: 'qg-cal-num' }, String(d)),
          files.map((x) => h('span', {
            class: 'qg-cal-chip' + (sel.type === 'file' && sel.key === x.report.key ? ' on' : ''), role: 'button', tabindex: '0',
            title: `${x.report.fileName}\nMedian submission date of this file. Click to see its answers.`,
            onclick: (e) => { e.stopPropagation(); select({ type: 'file', key: x.report.key }); },
            onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); select({ type: 'file', key: x.report.key }); } },
          }, files.length > 1 ? `File ${files.indexOf(x) + 1}` : 'File')),
          students ? h('span', { class: 'qg-cal-count' }, `${students} submitted`) : null);
          cells.push(cell);
        }
        months.append(h('div', { class: 'qg-cal-month' },
          h('div', { class: 'qg-cal-title' }, first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })),
          h('div', { class: 'qg-cal-grid' }, weekdays.map((w) => h('div', { class: 'qg-cal-wd' }, w)), cells)));
      }
      pane.append(months, h('p', { class: 'muted small' }, 'A “File” label marks the median submission date of a file: click it to see that file’s answers. '
        + 'A day with “submitted” shows how many of this group’s students submitted then: click the day to see what they submitted.'));
    } else {
      pane.append(h('p', { class: 'muted small' }, 'The checked files have no submission dates, so there is nothing to put on the calendar.'));
    }

    // The answers for the selection.
    if (sel.type === 'file') {
      const x = shown.find((r) => r.report.key === sel.key);
      const qs = list.filter((qn) => qn.at.has(x.report.key));
      pane.append(h('h3', { class: 'section-head' }, `File of ${x.label}`), h('p', { class: 'muted small', title: x.report.fileName }, 'Median submission date. Hover for the file name.'));
      if (qs.length) this.renderFull(pane, qs, { ...ctx, shown: [x] });
      else pane.append(h('p', { class: 'muted' }, 'No questions of this file match the filters.'));
    } else {
      const here = subs.get(sel.day);
      const [yy, mm, dd] = sel.day.split('-').map(Number);
      const who = ids.filter((id) => here.some((e) => e.id === id));
      const files = shown.filter((x) => here.some((e) => e.x === x));
      const answers = (qn, x, id) => {
        const i = qn.at.get(x.report.key);
        const mine = here.filter((e) => e.x === x && e.id === id);
        if (i === undefined || !mine.length) return null;
        return mine.map(({ a }) => ({ ...a.answers[i], attemptNo: a.attemptNo, attemptCount: a.attemptCount, submitted: a.submitted }));
      };
      const qs = list.filter((qn) => files.some((x) => qn.at.has(x.report.key)));
      pane.append(h('h3', { class: 'section-head' }, `Submitted on ${longDate(new Date(yy, mm - 1, dd))}`),
        h('p', { class: 'muted small' }, `${who.map((id) => this.nameOf(id, roster)).join(', ')} · every attempt made that day`));
      if (qs.length) this.renderFull(pane, qs, { ...ctx, shown: files, ids: who, answers });
      else pane.append(h('p', { class: 'muted' }, 'No questions match the filters.'));
    }
  }

  // Points chip, with the change since the answer before (previous date or attempt).
  pointsChip(a, max, prev) {
    if (!a || a.points === null || a.points === undefined) return null;
    const v = max ? a.points / max : null;
    let trend = null;
    if (prev && prev.points !== null && prev.points !== undefined) {
      const d = a.points - prev.points;
      trend = d > 0 ? h('span', { class: 'qg-up', title: `Up ${fmt(d)} from the answer before` }, '▲')
        : d < 0 ? h('span', { class: 'qg-down', title: `Down ${fmt(-d)} from the answer before` }, '▼') : null;
    }
    return h('span', { class: `qg-pts qg-${band(v)}` }, fmt(a.points), max ? ` / ${fmt(max)}` : '', trend ? [' ', trend] : null);
  }

  attemptTag(a) {
    return a.attemptCount > 1 ? h('span', { class: 'qg-attempt', title: `Attempt ${a.attemptNo} of ${a.attemptCount}` }, `Attempt ${a.attemptNo}/${a.attemptCount}`) : null;
  }

  // Every question in full, each student's answers from the checked dates side by side.
  renderFull(pane, list, { roster, shown, ids, answers, q, numberOf }) {
    for (const qn of list) {
      const card = h('section', { class: 'qg-question', id: 'qg-q' + numberOf.get(qn.key) });
      card.append(h('div', { class: 'qg-qhead' },
        h('span', { class: 'qg-qnum' }, `Q${numberOf.get(qn.key)}`),
        h('div', { class: 'qg-qtext' }, highlight(qn.text, q)),
        h('div', { class: 'qg-qmeta' },
          qn.max ? h('span', { class: 'muted small' }, `${fmt(qn.max)} pt${qn.max === 1 ? '' : 's'}`) : null,
          shown.length > 1 ? (qn.dates > 1 ? h('span', { class: 'badge badge-return', title: 'Asked on several of the checked dates' }, `Returning · ${qn.dates} dates`)
            : h('span', { class: 'muted small' }, `Only ${shown.find((x) => qn.at.has(x.report.key)).short}`)) : null)));
      const cols = shown.filter((x) => qn.at.has(x.report.key));
      const table = h('table', { class: 'qg-answers' + (cols.length > 1 ? ' qg-multi' : ''), style: `--cols:${cols.length}` },
        cols.length > 1 ? h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Student'), cols.map((x) => h('th', { scope: 'col', title: x.report.fileName }, x.short)))) : null,
        h('tbody', {}, ids.map((id) => {
          let prev = null;
          return h('tr', { class: id === this.focusStudent ? 'qg-focus' : null }, h('th', { scope: 'row' }, this.nameOf(id, roster)), cols.map((x) => {
            const list = answers(qn, x, id);
            if (!list) return h('td', {}, h('span', { class: 'muted small' }, 'No result'));
            return h('td', {}, list.map((a) => {
              const same = prev && a.text && prev.text === a.text;
              const block = h('div', { class: 'qg-ans', title: submittedText(a) || null },
                a.text ? h('div', { class: 'qg-text' }, highlight(a.text, q)) : h('span', { class: 'muted small' }, 'No answer'),
                h('div', { class: 'qg-foot' }, this.attemptTag(a), this.pointsChip(a, qn.max, prev),
                  a.text && words(a.text) > 3 ? h('span', { class: 'muted small' }, `${words(a.text)} words`) : null,
                  same ? h('span', { class: 'muted small', title: 'Exactly the same answer as the one before' }, 'same as before') : null));
              prev = a;
              return block;
            }));
          }));
        })));
      card.append(h('div', { class: 'qg-wrap' }, table));
      pane.append(card);
    }
  }

  // Compact: Q1, Q2, … as columns (one per checked date), answers clipped.
  renderQView(pane, list, { roster, shown, ids, answers, results, q, numberOf }) {
    const multi = shown.length > 1;
    const graded = shown.some((x) => x.report.maxScore > 0);
    const open = (qn) => {
      this.mode = 'full'; writeMode('full'); this.renderPane();
      const el = this.pane.querySelector('#qg-q' + numberOf.get(qn.key));
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start' });
    };
    const colsOf = (qn) => shown.filter((x) => qn.at.has(x.report.key));
    const head1 = h('tr', {}, h('th', { scope: 'col', rowspan: multi ? '2' : null }, 'Student'),
      list.map((qn) => h('th', { scope: 'colgroup', colspan: String(colsOf(qn).length), class: 'qg-qcol' + (qn.dates > 1 && multi ? ' qg-ret' : ''), title: qn.text },
        h('button', { type: 'button', class: 'linklike', onclick: () => open(qn) }, `Q${numberOf.get(qn.key)}`))),
      graded ? h('th', { scope: 'colgroup', colspan: String(shown.length), class: 'num' }, 'Score') : null);
    const head2 = multi ? h('tr', {}, list.flatMap((qn) => colsOf(qn).map((x) => h('th', { scope: 'col', class: 'qg-sub', title: x.report.fileName }, x.short))),
      graded ? shown.map((x) => h('th', { scope: 'col', class: 'qg-sub num', title: x.report.fileName }, x.short)) : null) : null;
    const body = ids.map((id) => h('tr', { class: id === this.focusStudent ? 'qg-focus' : null }, h('th', { scope: 'row' }, this.nameOf(id, roster)),
      list.flatMap((qn) => {
        let prev = null;
        return colsOf(qn).map((x) => {
          const as = answers(qn, x, id);
          if (!as) return h('td', { class: 'qg-qcell' }, h('span', { class: 'muted' }, '—'));
          const full = as.map((a) => [(a.attemptCount > 1 ? `Attempt ${a.attemptNo}/${a.attemptCount}. ` : '') + submittedText(a), a.text || 'No answer']
            .filter(Boolean).join('\n')).join('\n\n');
          return h('td', { class: 'qg-qcell', title: full }, as.map((a) => {
            const el = h('div', { class: 'qg-qans' }, this.attemptTag(a),
              a.text ? h('div', { class: 'qg-clip' }, highlight(a.text, q)) : h('span', { class: 'muted small' }, 'No answer'),
              this.pointsChip(a, qn.max, prev));
            prev = a;
            return el;
          }));
        });
      }),
      graded ? shown.map((x) => {
        const rs = results(x, id);
        return h('td', { class: 'num' }, rs.length ? h('strong', {}, rs.map((r) => fmt(r.score)).join(' → ')) : '—');
      }) : null));
    pane.append(h('div', { class: 'qg-wrap' }, h('table', { class: 'qg-qtable' }, h('thead', {}, head1, head2), h('tbody', {}, body))),
      h('p', { class: 'muted small' }, 'Hover an answer to read all of it, or click a question number to open it in full.'),
      h('details', { class: 'rubric-box', open: true }, h('summary', {}, `Questions (${list.length})`),
        h('ol', { class: 'qg-questions' }, list.map((qn) => h('li', { value: String(numberOf.get(qn.key)) }, highlight(qn.text, q),
          multi && qn.dates > 1 ? [' ', h('span', { class: 'badge badge-return' }, `Returning · ${qn.dates}`)] : null)))));
  }
}
