// Keyboard shortcut helpers shared by the views: key labels, the hint line
// under the navigation and the "Keyboard shortcuts" dialog.

import { h, clear } from './dom.js';

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
export const MOD = isMac ? '⌘' : 'Ctrl';
export const ALT = isMac ? '⌥' : 'Alt';

// Ctrl on Windows/Linux, Cmd on macOS.
export const primary = (e) => (isMac ? e.metaKey : e.ctrlKey) && !e.altKey;
export const plain = (e) => !e.ctrlKey && !e.metaKey && !e.altKey;
export const altOnly = (e) => e.altKey && !e.ctrlKey && !e.metaKey;

// True when the key goes to a text field, so single-letter shortcuts must not fire.
export function isTyping(e) {
  const t = e.target;
  if (!t || t.nodeType !== 1) return false;
  if (t.ownerDocument !== document) return true; // inside the visual editor iframe
  if (t.isContentEditable) return true;
  const tag = t.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return !['button', 'checkbox', 'radio', 'submit', 'reset', 'file'].includes(t.type);
  return false;
}

// Shortcuts only apply to the visible view, and not while a dialog or the busy overlay is up.
export function shortcutsBlocked(root) {
  return root.hidden || !!document.querySelector('dialog[open]') || !document.getElementById('busy').hidden;
}

// Renders a key combination: keys('Ctrl', 'S') → <kbd>Ctrl</kbd>+<kbd>S</kbd>.
export function keys(...ks) {
  const out = h('span', { class: 'keys' });
  ks.forEach((k, i) => { if (i) out.append('+'); out.append(h('kbd', {}, k)); });
  return out;
}

// A line like "⌥↑ ⌥↓ move between items · ? all shortcuts", with a button that opens the full list.
export function shortcutHint(items, onMore) {
  const p = h('p', { class: 'kbd-hint' });
  for (const [combos, label] of items) {
    p.append(h('span', { class: 'kbd-hint-item' }, combos.map((c) => keys(...c)), ' ', label));
  }
  p.append(h('button', { type: 'button', class: 'kbd-hint-more', onclick: onMore, title: 'Show all keyboard shortcuts' }, keys('?'), ' all shortcuts'));
  return p;
}

// groups: [[heading, [[[combo, …], description], …]], …]
export function showShortcuts(groups) {
  const dlg = document.getElementById('dialog');
  const body = clear(document.getElementById('dialog-body'));
  body.append(h('h2', {}, 'Keyboard shortcuts'));
  for (const [heading, rows] of groups) {
    body.append(h('h3', {}, heading), h('table', { class: 'kbd-table' }, rows.map(([combos, desc]) =>
      h('tr', {}, h('td', {}, combos.map((c, i) => [i ? h('span', { class: 'muted' }, ' or ') : null, keys(...c)])), h('td', {}, desc)))));
  }
  const actions = clear(document.getElementById('dialog-actions'));
  actions.append(h('button', { type: 'button', class: 'btn btn-primary', onclick: () => dlg.close() }, 'Close'));
  dlg.onclose = null;
  dlg.showModal();
}
