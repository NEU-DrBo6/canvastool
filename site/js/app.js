import { EditorView } from './ui/editor.js';
import { CompareView } from './ui/compare.js';

const views = {
  edit: document.getElementById('view-edit'),
  compare: document.getElementById('view-compare'),
  help: document.getElementById('view-help'),
};

const editor = new EditorView(views.edit);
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
show(['edit', 'compare', 'help'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'edit');

window.addEventListener('beforeunload', (e) => {
  if (editor.hasUnsavedChanges() || compare.hasUnsavedChanges()) { e.preventDefault(); e.returnValue = ''; }
});

// Keep the browser from opening files dropped outside a drop zone.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());
