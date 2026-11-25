export const $ = (id) => document.getElementById(id);

export function debounce(fn, ms) {
  let t = null;
  const d = (...args) => { clearTimeout(t); t = setTimeout(() => { t = null; fn(...args); }, ms); };
  d.flush = (...args) => { if (t) { clearTimeout(t); t = null; return fn(...args); } return undefined; };
  d.cancel = () => { clearTimeout(t); t = null; };
  return d;
}

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c != null) e.append(c);
  return e;
}

export function svgIcon(paths, cls = 'i') {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  s.setAttribute('class', cls);
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = paths;
  return s;
}

export const ICONS = {
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  speaker: '<path d="M5 9.5h3l4-3.5v12l-4-3.5H5z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  grip: '<circle cx="9" cy="6" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="6" r="1.4" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="9" cy="18" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="18" r="1.4" fill="currentColor" stroke="none"/>',
  plus: '<path d="M12 6v12M6 12h12"/>',
  columns: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M12 5v14"/>',
  eyeOff: '<path d="M3 3l18 18"/><path d="M10.6 6.1A9.8 9.8 0 0 1 12 6c5 0 8.5 4.5 9 6-.3.8-1.3 2.4-2.9 3.8M6.4 7.6C4.5 8.9 3.3 10.7 3 12c.5 1.5 4 6 9 6 1.5 0 2.8-.4 4-1"/>',
};

// ---------- toast ----------
let toastTimer = null;
export function toast(msg, opts = {}) {
  const t = $('toast');
  $('toast-text').textContent = msg;
  const btn = $('toast-action');
  btn.textContent = opts.action ? opts.action.label : '';
  btn.onclick = opts.action ? () => { t.classList.remove('visible'); opts.action.run(); } : null;
  t.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('visible'), opts.duration || (opts.action ? 6000 : 1800));
}

// ---------- keyboard combos ----------
const NAMED = { ' ': 'Space', Spacebar: 'Space', Esc: 'Escape', Del: 'Delete', Left: 'ArrowLeft', Right: 'ArrowRight', Up: 'ArrowUp', Down: 'ArrowDown' };
export function comboFromEvent(e) {
  let key = NAMED[e.key] || e.key;
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'Dead', 'Unidentified', 'Process'].includes(key)) return null;
  const isChar = key.length === 1;
  if (isChar) key = key.toUpperCase();
  const mods = [];
  if (e.ctrlKey || e.metaKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  // For symbol characters Shift is already "inside" the character (Ctrl+Shift+= is Ctrl++)
  if (e.shiftKey && !(isChar && !/[A-Z0-9]/.test(key))) mods.push('Shift');
  return [...mods, key].join('+');
}

const PRETTY = { ArrowRight: '→', ArrowLeft: '←', ArrowUp: '↑', ArrowDown: '↓', PageDown: 'Page Down', PageUp: 'Page Up', '-': '−' };
export function prettyCombo(combo) {
  if (!combo) return '';
  const parts = combo.split('+');
  // "Ctrl++" splits into ['Ctrl', '', '']
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === '' && i === parts.length - 1) { out.push('+'); break; }
    if (parts[i] === '') continue;
    out.push(PRETTY[parts[i]] || parts[i]);
  }
  return out.join(' ');
}

export function fileNameOf(path) {
  return String(path).split(/[\\/]/).pop();
}

export async function sha256Hex(bytes) {
  const h = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function formatBytes(n) {
  if (!n) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

export function relativeDay(ts) {
  const d = new Date(ts);
  const now = new Date();
  const days = Math.floor((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
  if (days <= 0) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (days === 1) return 'Yesterday';
  if (days < 7) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}
