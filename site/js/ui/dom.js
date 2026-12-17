// Tiny DOM helpers for the UI.

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function debounce(fn, ms) {
  let t;
  const wrapped = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  wrapped.flush = (...args) => { clearTimeout(t); return fn(...args); };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

let busyCount = 0;
export async function withBusy(message, fn) {
  const overlay = document.getElementById('busy');
  const label = document.getElementById('busy-label');
  busyCount++;
  label.textContent = message;
  overlay.hidden = false;
  try {
    return await fn((pct) => { label.textContent = `${message} ${Math.round(pct)}%`; });
  } finally {
    if (--busyCount === 0) overlay.hidden = true;
  }
}

export function toast(message, kind = 'info') {
  const host = document.getElementById('toasts');
  const t = h('div', { class: `toast toast-${kind}`, role: 'status' }, message);
  host.append(t);
  setTimeout(() => t.classList.add('fade'), 3500);
  setTimeout(() => t.remove(), 4200);
}

export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// A drop zone + file picker. onFile(file) is called with the chosen File;
// with multiple, once for each chosen or dropped file.
export function dropZone({ title, hint, onFile, accept = '.imscc,.zip', multiple = false }) {
  const input = h('input', { type: 'file', accept, hidden: true, multiple });
  const zone = h('label', { class: 'dropzone', tabindex: '0' },
    h('div', { class: 'dz-icon', 'aria-hidden': 'true' }, '⇧'),
    h('div', { class: 'dz-title' }, title),
    h('div', { class: 'dz-hint' }, hint || 'Drop a Canvas export (.imscc) here, or click to choose a file.'),
    input,
  );
  input.addEventListener('change', () => { for (const f of multiple ? [...input.files] : [...input.files].slice(0, 1)) onFile(f); input.value = ''; });
  zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('over');
    for (const f of multiple ? [...e.dataTransfer.files] : [...e.dataTransfer.files].slice(0, 1)) onFile(f);
  });
  return zone;
}

// Lays out a sidebar + pane in a .ws-main grid with a draggable divider.
// The width is shared by all views and remembered between visits.
const SIDEBAR_KEY = 'canvastool.sidebarWidth';
const SIDEBAR_MIN = 200;
const PANE_MIN = 320;

function readSidebarWidth() {
  const v = Number(localStorage.getItem(SIDEBAR_KEY));
  return Number.isFinite(v) && v >= SIDEBAR_MIN ? v : 320;
}

export function splitLayout(sidebar, pane) {
  const main = h('div', { class: 'ws-main' });
  const handle = h('div', {
    class: 'ws-resizer', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical',
    'aria-label': 'Resize navigation', title: 'Drag to resize',
  });
  const apply = (w, save) => {
    const max = Math.max(SIDEBAR_MIN, (main.clientWidth || window.innerWidth) - PANE_MIN);
    w = Math.round(Math.min(max, Math.max(SIDEBAR_MIN, w)));
    main.style.setProperty('--sidebar-w', w + 'px');
    handle.setAttribute('aria-valuenow', String(w));
    if (save) try { localStorage.setItem(SIDEBAR_KEY, String(w)); } catch { /* private mode */ }
    return w;
  };
  apply(readSidebarWidth(), false);

  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const left = main.getBoundingClientRect().left;
    document.body.classList.add('resizing');
    const move = (ev) => apply(ev.clientX - left, false);
    const up = (ev) => {
      apply(ev.clientX - left, true);
      document.body.classList.remove('resizing');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
  handle.addEventListener('dblclick', () => apply(320, true));
  handle.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 60 : 20;
    const cur = sidebar.getBoundingClientRect().width;
    if (e.key === 'ArrowLeft') { e.preventDefault(); apply(cur - step, true); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); apply(cur + step, true); }
  });

  main.append(sidebar, handle, pane);
  return main;
}
