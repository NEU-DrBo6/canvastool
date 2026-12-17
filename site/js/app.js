import { EditorView } from './ui/editor.js';
import { CompareView } from './ui/compare.js';
import { QuizGroupsView } from './ui/groups.js';

const views = {
  edit: document.getElementById('view-edit'),
  compare: document.getElementById('view-compare'),
  groups: document.getElementById('view-groups'),
  help: document.getElementById('view-help'),
};

const editor = new EditorView(views.edit);
new QuizGroupsView(views.groups);
const compare = new CompareView(views.compare, {
  openInEditor: async (pkg) => {
    show('edit');
    await editor.open(pkg);
  },
});

function show(name) {
  for (const [k, el] of Object.entries(views)) el.hidden = k !== name;
  for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-current', b.dataset.view === name ? 'page' : 'false');
  if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
}

for (const b of document.querySelectorAll('[data-view]')) b.addEventListener('click', () => show(b.dataset.view));
show(['edit', 'compare', 'groups', 'help'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'edit');

// Edits are saved in the browser as they happen (autosave.js). Write anything
// still pending when the page is hidden, and only warn on leaving when the
// edits are not safely stored yet. Compare decisions are not saved.
window.addEventListener('beforeunload', (e) => {
  editor.saveNow();
  if (editor.unloadRisk() || compare.hasUnsavedChanges()) { e.preventDefault(); e.returnValue = ''; }
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') editor.saveNow(); });
window.addEventListener('pagehide', () => editor.saveNow());

// Keep the browser from opening files dropped outside a drop zone.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());
