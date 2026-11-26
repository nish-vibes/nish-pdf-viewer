// Chrome: the hover header, appearance, sidebar, file details, bindings, metronome
// and laser pointer.
import { S, HUD_TOP_MARGIN, HUD_HIDE_DELAY_MS, MODES, MODE_LABELS, ACTIONS, keysFor } from './state.js';
import { $, el, svgIcon, ICONS, toast, prettyCombo, formatBytes, relativeDay, comboFromEvent } from './util.js';
import { on, emit } from './bus.js';
import { saveSettings, markNotesChanged, flushNotes } from './library.js';
import { backend } from './backend.js';
import { activateDoc, closeDoc, moveDoc, openPath, goToPage, pinPagePill, hidePagePill, preserveCenter, pushHistory, setDeskFollow, syncDesk,
  docsInView, docInView, showBeside, hidePane, moveDocPane, dropTargetAt, showDropHint, dropDoc } from './viewer.js';

const dom = {
  hud: $('top-hud-wrap'),
  bar: $('top-hud-bar'),
  tooltip: $('tooltip'),
  metro: $('metronome-widget'),
  laserTip: $('laser-hud-tip'),
  sidebar: $('sidebar'),
  filePop: $('file-pop'),
  btnFile: $('btn-file'),
  docName: $('hud-doc-name'),
};

// =====================================================================
// Appearance
// =====================================================================
let lastLook = null;
export function syncAppearance() {
  const root = document.documentElement;
  const look = `${S.mode}|${S.reduceContrast}`;
  if (lastLook !== null && look !== lastLook) emit('appearance-changed');
  lastLook = look;
  root.setAttribute('data-resolved-mode', S.mode);
  root.classList.toggle('candlelight-on', S.candlelight);
  root.classList.toggle('reduce-contrast-on', S.reduceContrast);
  $('mode-tabs').querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === S.mode)));
  $('btn-candle').setAttribute('aria-pressed', String(S.candlelight));
  applyCandleIntensity();
  $('btn-contrast').setAttribute('aria-pressed', String(S.reduceContrast));
}
// In a very narrow window only the current mode shows; clicking it steps to the next one.
$('mode-tabs').querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => {
  if ($('top-hud-wrap').classList.contains('c4') && b.dataset.mode === S.mode) setMode(MODES[(MODES.indexOf(S.mode) + 1) % MODES.length]);
  else setMode(b.dataset.mode);
}));
export function setMode(m) {
  S.mode = m;
  try { localStorage.setItem('nish.mode', m); } catch (_) {}
  saveSettings(); syncAppearance();
}
export function cycleMode() { setMode(MODES[(MODES.indexOf(S.mode) + 1) % MODES.length]); toast(`${MODE_LABELS[S.mode]} mode`); }
export function toggleCandlelight() {
  S.candlelight = !S.candlelight;
  if (S.candlelight) S.reduceContrast = true;
  saveSettings(); syncAppearance();
  toast(S.candlelight ? 'Candlelight on, with reduced contrast' : 'Candlelight off');
  if (S.candlelight && candleHover) showCandlePop(); else if (!S.candlelight) hideCandlePop(true);
}

// ---------- candlelight intensity: a slider that appears while hovering the candle button ----------
const candlePop = $('candle-pop');
const candleBtn = $('btn-candle');
const candleRange = $('candle-range');
let candleHover = false, candleTimer = null;
function applyCandleIntensity() {
  const k = S.candleIntensity ?? 1;
  document.documentElement.style.setProperty('--candle', String(k));
  const pct = Math.round(k * 100);
  candleRange.value = String(pct);
  candleRange.style.setProperty('--fill', `${((pct - 20) / 180) * 100}%`);
  $('candle-val').textContent = `${pct}%`;
}
function showCandlePop() {
  clearTimeout(candleTimer);
  if (!S.candlelight) return;
  applyCandleIntensity();
  hideTooltip();
  candlePop.classList.remove('hidden');
  const r = candleBtn.getBoundingClientRect();
  candlePop.style.left = `${Math.round(Math.max(12, Math.min(innerWidth - candlePop.offsetWidth - 12, r.left + r.width / 2 - candlePop.offsetWidth / 2)))}px`;
  candlePop.style.top = `${Math.round(r.bottom + 10)}px`;
  updateHud();
}
function hideCandlePop(now = false) {
  clearTimeout(candleTimer);
  const go = () => {
    if (candlePop.classList.contains('hidden')) return;
    candlePop.classList.add('hidden');
    scheduleHudHide();
    updateHud();
  };
  if (now) go(); else candleTimer = setTimeout(go, 450);
}
candleBtn.addEventListener('mouseenter', () => {
  candleHover = true;
  clearTimeout(candleTimer);
  if (!candlePop.classList.contains('hidden')) return;
  candleTimer = setTimeout(showCandlePop, 220);
});
candleBtn.addEventListener('mouseleave', () => { candleHover = false; if (!candlePop.matches(':hover')) hideCandlePop(); });
candlePop.addEventListener('mouseenter', () => clearTimeout(candleTimer));
candlePop.addEventListener('mouseleave', () => { if (!candleBtn.matches(':hover') && document.activeElement !== candleRange) hideCandlePop(); });
candlePop.addEventListener('mousedown', (e) => e.stopPropagation());
candleRange.addEventListener('blur', () => { if (!candlePop.matches(':hover') && !candleBtn.matches(':hover')) hideCandlePop(); });
candleRange.addEventListener('input', () => {
  S.candleIntensity = Number(candleRange.value) / 100;
  applyCandleIntensity();
  saveSettings();
});
export { applyCandleIntensity, hideCandlePop };
export function toggleReduceContrast() {
  S.reduceContrast = !S.reduceContrast;
  saveSettings(); syncAppearance();
  toast(S.reduceContrast ? 'Reduce contrast on' : 'Reduce contrast off');
}

export function initReduceContrastTable() {
  const vals = [];
  for (let i = 0; i <= 100; i++) vals.push(Math.min(0.92, Math.max(0.08, i / 100)).toFixed(4));
  const t = vals.join(' ');
  ['rc-func-r', 'rc-func-g', 'rc-func-b'].forEach((id) => $(id).setAttribute('tableValues', t));
}

export function generatePaperTexture() {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;
  let seed = 48271;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  for (let i = 0; i < d.length; i += 4) {
    const grain = (rand() - 0.5) * 9 + (rand() - 0.5) * 5;
    const v = Math.max(238, Math.min(255, Math.round(251 + grain)));
    d[i] = v; d[i + 1] = Math.max(234, Math.min(255, v - 2)); d[i + 2] = Math.max(226, Math.min(255, v - 6)); d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  ctx.lineCap = 'round';
  for (let f = 0; f < 85; f++) {
    const x = rand() * size, y = rand() * size, len = 3 + rand() * 8, a = rand() * Math.PI * 2;
    ctx.strokeStyle = rand() > 0.5 ? 'rgba(176,158,128,.045)' : 'rgba(255,255,255,.09)';
    ctx.lineWidth = 0.6;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len); ctx.stroke();
  }
  document.documentElement.style.setProperty('--paper-texture-url', `url("${c.toDataURL('image/png')}")`);
}

// =====================================================================
// Hover header: shows in the top 96 px, hides 2 s after the pointer leaves,
// and a click on the workspace dismisses all chrome until the pointer returns.
// =====================================================================
const laserActive = () => S.laserToggled || S.laserHeld;

function clearHudTimer() { if (S.hudHideTimer) { clearTimeout(S.hudHideTimer); S.hudHideTimer = null; } }

function anyPanelOpen() {
  return !$('link-pop').classList.contains('hidden') || S.findOpen || !dom.filePop.classList.contains('hidden') || !$('print-menu').classList.contains('hidden') || !$('candle-pop').classList.contains('hidden');
}

function scheduleHudHide() {
  if (S.hudHideTimer || !S.hudShown || S.hudHovered || S.hudInputFocused || anyPanelOpen() || !S.doc || laserActive()) return;
  S.hudHideTimer = setTimeout(() => {
    S.hudHideTimer = null;
    if (!laserActive() && (!S.pointerInWindow || S.pointerY > HUD_TOP_MARGIN) && !S.hudHovered && !S.hudInputFocused && !anyPanelOpen() && S.doc) {
      S.hudShown = false;
      updateHud();
    }
  }, HUD_HIDE_DELAY_MS);
}

export function updateHud() {
  const laser = laserActive();
  const show = !laser && !S.hudDismissed && (S.hudShown || S.hudHovered || S.hudInputFocused || anyPanelOpen() || !S.doc);
  document.body.classList.toggle('hud-dismissed', (S.hudDismissed || laser) && !!S.doc);
  document.body.classList.toggle('metro-dismissed', S.metroDismissed && !!S.doc);
  dom.hud.classList.toggle('visible', show);
  $('win-island').classList.toggle('visible', !laser && (show || S.windowControlsHot || !S.doc));
  pinPagePill(show && !!S.doc);
  if (!show) hideTooltip();
  dom.laserTip.classList.toggle('visible', laser && S.pointerInWindow && S.pointerY <= HUD_TOP_MARGIN);
}
on('hud-refresh', () => { if (S.findOpen) { S.hudDismissed = false; S.hudShown = true; clearHudTimer(); } else scheduleHudHide(); updateHud(); });

export function dismissAllWorkspaceControls(x, y) {
  if (!S.doc) return;
  clearHudTimer();
  S.hudShown = false; S.hudDismissed = true; S.metroDismissed = true; S.hudHovered = false; S.hudInputFocused = false;
  S.dismissOrigin = { x, y };
  S.dismissRequireReenterTop = y <= HUD_TOP_MARGIN;
  closeFilePop();
  closePrintMenu();
  hideCandlePop(true);
  emit('close-find');
  dom.metro.classList.remove('expanded');
  hidePagePill();
  if (document.activeElement && (dom.hud.contains(document.activeElement) || dom.metro.contains(document.activeElement))) document.activeElement.blur();
  updateHud();
}
on('workspace-click', dismissAllWorkspaceControls);

window.addEventListener('mousemove', (e) => {
  S.pointerInWindow = true;
  S.pointerY = e.clientY;
  S.pointerX = e.clientX;
  S.laserX = e.clientX;
  S.laserY = e.clientY;
  // The window buttons answer to the top-right corner even when the header is dismissed.
  S.windowControlsHot = e.clientY <= 64 && e.clientX >= innerWidth - 220;
  if (laserActive()) { updateHud(); return; }
  if (S.hudDismissed) {
    const dist = Math.hypot(e.clientX - S.dismissOrigin.x, e.clientY - S.dismissOrigin.y);
    if (S.dismissRequireReenterTop) {
      if (e.clientY > HUD_TOP_MARGIN) S.dismissRequireReenterTop = false;
      else if (e.clientY <= 44 && dist > 24) { S.hudDismissed = false; S.dismissRequireReenterTop = false; }
    } else if (e.clientY <= HUD_TOP_MARGIN && dist > 18) {
      S.hudDismissed = false;
    }
  }
  if (!S.hudDismissed) {
    if (e.clientY <= HUD_TOP_MARGIN) { clearHudTimer(); S.hudShown = true; }
    else if (S.hudShown) scheduleHudHide();
  }
  if (S.metroDismissed) {
    const dist = Math.hypot(e.clientX - S.dismissOrigin.x, e.clientY - S.dismissOrigin.y);
    if (e.clientX >= innerWidth - 200 && e.clientY >= innerHeight - 140 && dist > 18) S.metroDismissed = false;
  }
  // Page number shows near the bottom-right corner, where it lives
  if (S.doc && e.clientX >= innerWidth - 220 && e.clientY >= innerHeight - 150 && !S.metroDismissed) pinPagePill(true);
  else if (S.doc && !dom.hud.classList.contains('visible')) pinPagePill(false);
  updateHud();
}, { passive: true });

document.documentElement.addEventListener('mouseleave', () => {
  S.pointerInWindow = false;
  S.windowControlsHot = false;
  if (!laserActive() && S.hudShown) scheduleHudHide();
  updateHud();
});
dom.hud.addEventListener('mouseenter', () => { if (laserActive()) return; S.hudHovered = true; clearHudTimer(); updateHud(); });
dom.hud.addEventListener('mouseleave', () => { S.hudHovered = false; if (S.pointerY > HUD_TOP_MARGIN) scheduleHudHide(); updateHud(); });
dom.hud.addEventListener('focusin', () => { S.hudInputFocused = true; clearHudTimer(); updateHud(); });
dom.hud.addEventListener('focusout', () => { S.hudInputFocused = false; if (S.pointerY > HUD_TOP_MARGIN) scheduleHudHide(); updateHud(); });
dom.hud.addEventListener('mousedown', (e) => e.stopPropagation());

// ---------- tooltips with the current shortcut ----------
let tipTimer = null;
function hideTooltip() { clearTimeout(tipTimer); dom.tooltip.classList.remove('visible'); }
dom.bar.addEventListener('mouseover', (e) => {
  const b = e.target.closest('[data-tip], [data-action]');
  if (!b) return;
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => {
    if ((b.id === 'btn-candle' && !$('candle-pop').classList.contains('hidden')) || (b.id === 'btn-print' && isPrintMenuOpen())) return;
    const label = b.dataset.tip || b.textContent.trim();
    const key = b.dataset.action ? keysFor(b.dataset.action)[0] : null;
    dom.tooltip.replaceChildren(label);
    if (key) dom.tooltip.append(el('span', { class: 'tip-key', text: prettyCombo(key) }));
    const r = b.getBoundingClientRect();
    dom.tooltip.classList.add('visible');
    const tw = dom.tooltip.offsetWidth;
    dom.tooltip.style.left = `${Math.max(8, Math.min(innerWidth - tw - 8, r.left + r.width / 2 - tw / 2))}px`;
    dom.tooltip.style.top = `${r.bottom + 8}px`;
  }, 450);
});
dom.bar.addEventListener('mouseout', (e) => { if (!e.relatedTarget || !dom.bar.contains(e.relatedTarget)) hideTooltip(); });
dom.bar.addEventListener('click', hideTooltip);

export function refreshBindingHints() {
  document.querySelectorAll('[data-binding-hint]').forEach((n) => {
    n.textContent = prettyCombo(keysFor(n.dataset.bindingHint)[0] || '');
  });
}

on('doc-activated', (doc) => {
  dom.docName.textContent = doc ? doc.name : 'No file open';
  dom.btnFile.title = doc ? doc.path : '';
  ['btn-sheet', 'btn-fit', 'btn-scribble', 'btn-stamp', 'btn-find', 'btn-print', 'btn-file'].forEach((id) => { $(id).disabled = !doc; });
  $('btn-sheet').setAttribute('aria-pressed', String(!!doc?.view.sheet));
  closeFilePop();
  if (!doc) { S.hudDismissed = false; S.metroDismissed = false; }
  updateHud();
});
on('sheet-changed', () => $('btn-sheet').setAttribute('aria-pressed', String(!!S.doc?.view.sheet)));

// =====================================================================
// Sidebar: open files, bookmarks, recent files
// =====================================================================
export function setSidebar(open) {
  preserveCenter(() => {
    S.sidebarOpen = open;
    dom.sidebar.classList.toggle('hidden', !open);
    document.body.classList.toggle('sidebar-open', open);
  });
  $('btn-sidebar').setAttribute('aria-pressed', String(open));
  $('btn-sidebar').setAttribute('aria-label', open ? 'Hide sidebar' : 'Show sidebar');
  if (open) renderSidebar();
}
export const toggleSidebar = () => setSidebar(!S.sidebarOpen);
on('request-sidebar', (v) => setSidebar(v));

function renderSidebar() {
  renderOpenList();
  renderBookmarks();
  renderRecent();
}
on('docs-changed', () => { if (S.sidebarOpen) renderOpenList(); });
on('doc-activated', () => { if (S.sidebarOpen) { renderOpenList(); renderBookmarks(); } });
on('outline-loaded', (doc) => { if (S.sidebarOpen && doc === S.doc) renderBookmarks(); });
on('recent-changed', () => { renderRecent(); renderEmptyRecent(); });
on('page-changed', () => { if (S.sidebarOpen) markCurrentBookmark(); });

// Two groups: files shown in the workspace (up to four, side by side) and files that
// are open but not on screen ("working memory"). Drag a file's handle onto the
// workspace to show it beside another file or in its place.
function renderOpenList() {
  const inView = docsInView();
  const memory = S.docs.filter((d) => !inView.includes(d));
  const multi = inView.length > 1;
  const list = $('sb-open');
  list.replaceChildren();
  $('sb-open-count').textContent = String(inView.length);
  if (!inView.length) list.append(el('div', { class: 'sb-empty', text: 'No files open' }));
  inView.forEach((doc) => list.append(docRow(doc, 'view', multi)));
  const mem = $('sb-mem');
  mem.replaceChildren();
  $('sb-mem-count').textContent = String(memory.length);
  $('sb-mem-wrap').classList.toggle('hidden', !memory.length);
  memory.forEach((doc) => mem.append(docRow(doc, 'memory', multi)));
}

function docRow(doc, kind, multi) {
  const handle = el('span', { class: 'handle', 'aria-hidden': 'true', title: 'Drag onto the pages to show it there or beside, or drag to reorder' });
  handle.append(svgIcon(ICONS.grip));
  const close = el('button', { class: 'btn row-x', type: 'button', 'aria-label': `Close ${doc.name}`, title: 'Close' });
  close.append(svgIcon(ICONS.x));
  close.addEventListener('click', (e) => { e.stopPropagation(); closeDoc(doc); });
  const extra = [];
  if (kind === 'memory') {
    const beside = el('button', { class: 'btn row-x row-act', type: 'button', 'aria-label': `Show ${doc.name} beside`, title: 'Show beside (Ctrl+click)' });
    beside.append(svgIcon(ICONS.columns));
    beside.addEventListener('click', (e) => { e.stopPropagation(); showBeside(doc); });
    extra.push(beside);
  } else if (multi) {
    const out = el('button', { class: 'btn row-x row-act', type: 'button', 'aria-label': `Take ${doc.name} out of view`, title: 'Take out of view' });
    out.append(svgIcon(ICONS.eyeOff));
    out.addEventListener('click', (e) => { e.stopPropagation(); hidePane(doc); });
    extra.push(out);
  }
  const row = el('div', {
    class: `row${doc === S.doc ? ' current' : ''}`, role: 'listitem', tabindex: '0', title: doc.path,
    'aria-current': doc === S.doc ? 'true' : null,
    'aria-label': `${doc.name}, ${doc.numPages} pages.${kind === 'memory' ? ' Ctrl+Enter shows it beside.' : ''} Alt+Up or Alt+Down moves it.`,
  }, handle, el('span', { class: 'nm', text: doc.name }), el('span', { class: 'mt hide-on-hover', text: `${doc.numPages} p` }), ...extra, close);
  row._doc = doc;
  row.addEventListener('click', (e) => {
    if (row._dragged) { row._dragged = false; return; } // the click that ends a drag
    if (e.ctrlKey && kind === 'memory') showBeside(doc); else activateDoc(doc);
  });
  row.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { if (e.ctrlKey && kind === 'memory') showBeside(doc); else activateDoc(doc); }
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      e.stopPropagation();
      reorderWithin(kind, doc, e.key === 'ArrowUp' ? -1 : 1);
    }
    if (e.key === 'Delete') { e.stopPropagation(); closeDoc(doc); }
  });
  // Drag from the handle only (pointer events: HTML5 drag and drop is unavailable on
  // Windows while native file dropping is on).
  handle.addEventListener('pointerdown', (e) => startRowDrag(e, doc, row, kind));
  return row;
}

// Up/down inside a group: the workspace group orders the panes left to right.
function reorderWithin(kind, doc, dir) {
  if (kind === 'view') {
    const docs = docsInView();
    const i = docs.indexOf(doc);
    moveDocPane(doc, dir < 0 ? i - 1 : i + 2);
  } else {
    const docs = S.docs.filter((d) => !docInView(d));
    const i = docs.indexOf(doc);
    const target = docs[dir < 0 ? i - 1 : i + 2] || null;
    if (dir < 0 && i === 0) return;
    moveDoc(S.docs.indexOf(doc), target ? S.docs.indexOf(target) : S.docs.length);
  }
  requestAnimationFrame(() => [...document.querySelectorAll('#sidebar .row')].find((r) => r._doc === doc)?.focus());
}

let dropline = null;
function showDropline(row, after) {
  if (!dropline) dropline = el('div', { class: 'dropline', 'aria-hidden': 'true' });
  if (after) row.after(dropline); else row.before(dropline);
}
function removeDropline() { dropline?.remove(); }

function startRowDrag(e, doc, row, kind) {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const handle = e.currentTarget;
  handle.setPointerCapture(e.pointerId);
  const listEl = kind === 'view' ? $('sb-open') : $('sb-mem');
  const rows = () => [...listEl.querySelectorAll('.row')];
  let target = null; // { list: index } or { workspace: drop target }
  let moved = false;
  const sx = e.clientX, sy = e.clientY;
  const move = (ev) => {
    if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
    moved = true;
    row.classList.add('dragging');
    document.body.classList.add('dragging-doc');
    const sbr = dom.sidebar.getBoundingClientRect();
    if (S.sidebarOpen && ev.clientX <= sbr.right) {
      showDropHint(null);
      const list = rows();
      let k = list.length;
      for (let j = 0; j < list.length; j++) {
        const r = list[j].getBoundingClientRect();
        if (ev.clientY < r.top + r.height / 2) { k = j; break; }
      }
      target = { list: k };
      if (!list.length) { removeDropline(); return; }
      if (k < list.length) showDropline(list[k], false); else showDropline(list[list.length - 1], true);
    } else {
      removeDropline();
      const t = dropTargetAt(ev.clientX, ev.clientY, doc);
      target = t ? { workspace: t } : null;
      showDropHint(t);
    }
  };
  const up = () => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', up);
    handle.removeEventListener('pointercancel', up);
    row.classList.remove('dragging');
    document.body.classList.remove('dragging-doc');
    removeDropline();
    showDropHint(null);
    if (moved) { row._dragged = true; setTimeout(() => { row._dragged = false; }, 0); }
    if (!moved || !target) return;
    if (target.workspace) { dropDoc(target.workspace, doc); return; }
    const list = rows().map((r) => r._doc);
    if (kind === 'view') moveDocPane(doc, target.list);
    else {
      const before = list[target.list] || null;
      moveDoc(S.docs.indexOf(doc), before ? S.docs.indexOf(before) : S.docs.length);
    }
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', up);
  handle.addEventListener('pointercancel', up);
}

function renderBookmarks() {
  const wrap = $('sb-bm-wrap');
  const list = $('sb-bookmarks');
  const doc = S.doc;
  list.replaceChildren();
  if (!doc) { wrap.classList.add('hidden'); return; }
  wrap.classList.remove('hidden');
  $('sb-bm-doc').textContent = doc.name.replace(/\.pdf$/i, '');
  if (doc.outline === null) { list.append(el('div', { class: 'sb-empty', text: 'Reading bookmarks…' })); return; }
  if (!doc.outline.length) { list.append(el('div', { class: 'sb-empty', text: 'This PDF has no bookmarks' })); return; }
  doc.outline.forEach((b, i) => {
    const row = el('button', { class: `row${b.depth === 1 ? ' bm-child' : b.depth >= 2 ? ' bm-child2' : ''}`, type: 'button', 'data-bm': String(i), title: b.title },
      el('span', { class: 'nm', text: b.title }), el('span', { class: 'mt', text: b.page ? String(b.page) : '' }));
    row.addEventListener('click', () => {
      if (b.page) { pushHistory(); goToPage(b.page, { instant: true, forcePill: true }); pushHistory(); }
      else if (b.url) backend.openUrl(b.url).catch(() => {});
    });
    list.append(row);
  });
  markCurrentBookmark();
}

function markCurrentBookmark() {
  const doc = S.doc;
  if (!doc?.outline?.length) return;
  let cur = -1;
  doc.outline.forEach((b, i) => { if (b.page && b.page <= doc.view.page && (cur < 0 || b.page >= doc.outline[cur].page)) cur = i; });
  $('sb-bookmarks').querySelectorAll('.row').forEach((r) => {
    const here = Number(r.dataset.bm) === cur;
    r.classList.toggle('here', here);
    if (here) r.setAttribute('aria-current', 'location'); else r.removeAttribute('aria-current');
  });
}

function recentRow(r, compact) {
  const x = el('button', { class: 'btn row-x', type: 'button', 'aria-label': `Remove ${r.name} from recent` });
  x.append(svgIcon(ICONS.x));
  x.addEventListener('click', (e) => { e.stopPropagation(); import('./library.js').then((m) => { m.removeRecent(r.path); emit('recent-changed'); }); });
  const row = el('div', { class: 'row', role: 'button', tabindex: '0', title: r.path },
    el('span', { class: 'nm', text: r.name }), el('span', { class: 'mt hide-on-hover', text: relativeDay(r.openedAt) }), x);
  const open = () => openPath(r.path, { fromRecent: true });
  row.addEventListener('click', open);
  row.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
  return row;
}

function renderRecent() {
  const list = $('sb-recent');
  list.replaceChildren();
  if (!S.recent.length) { list.append(el('div', { class: 'sb-empty', text: 'Files you open show up here' })); return; }
  S.recent.slice(0, 12).forEach((r) => list.append(recentRow(r)));
}

export function renderEmptyRecent() {
  const box = $('empty-recent');
  box.replaceChildren();
  if (!S.recent.length) return;
  box.append(el('div', { class: 'grp' }, el('span', { text: 'Recent' })));
  S.recent.slice(0, 6).forEach((r) => box.append(recentRow(r)));
}

dom.sidebar.addEventListener('mousedown', (e) => e.stopPropagation());

// =====================================================================
// File details popover
// =====================================================================
function renderTags() {
  const box = $('fp-tags');
  box.replaceChildren();
  const tags = S.doc?.notes.meta.tags || [];
  tags.forEach((t, i) => {
    const rm = el('button', { type: 'button', 'aria-label': `Remove tag ${t}`, text: '×' });
    rm.addEventListener('click', () => { S.doc.notes.meta.tags.splice(i, 1); markNotesChanged(S.doc); renderTags(); });
    box.append(el('span', { class: 'chip' }, t, rm));
  });
}

export function openFilePop() {
  const doc = S.doc;
  if (!doc) return;
  $('fp-name').textContent = doc.name;
  const folder = doc.path.replace(/[\\/][^\\/]*$/, '');
  $('fp-info').textContent = [`${doc.numPages} pages`, formatBytes(doc.size), folder].filter(Boolean).join(' · ');
  fillFileFields();
  $('fp-tag-input').value = '';
  dom.filePop.classList.remove('hidden');
  dom.btnFile.setAttribute('aria-expanded', 'true');
  const r = dom.btnFile.getBoundingClientRect();
  dom.filePop.style.left = `${Math.max(12, Math.min(innerWidth - 372, r.left))}px`;
  dom.filePop.style.top = `${r.bottom + 10}px`;
  S.hudDismissed = false; S.hudShown = true;
  updateHud();
}
export function closeFilePop() {
  if (dom.filePop.classList.contains('hidden')) return;
  dom.filePop.classList.add('hidden');
  dom.btnFile.setAttribute('aria-expanded', 'false');
  if (fpDoc) flushNotes(fpDoc);
  scheduleHudHide();
  updateHud();
}
export const isFilePopOpen = () => !dom.filePop.classList.contains('hidden');
dom.btnFile.addEventListener('click', () => (isFilePopOpen() ? closeFilePop() : openFilePop()));
dom.filePop.addEventListener('mousedown', (e) => e.stopPropagation());
document.addEventListener('mousedown', (e) => {
  if (isFilePopOpen() && !e.target.closest('#file-pop, #btn-file')) closeFilePop();
});
// The fields belong to the document that was active when the popover opened.
let fpDoc = null;
function fillFileFields() {
  const doc = S.doc;
  fpDoc = doc;
  if (!doc) return;
  $('fp-composer').value = doc.notes.meta.composer || '';
  $('fp-key').value = doc.notes.meta.key || '';
  renderTags();
}
function metaInput(field) {
  return (e) => {
    const doc = fpDoc;
    if (!doc || doc !== S.doc) return;
    doc.notes.meta[field] = e.target.value;
    markNotesChanged(doc);
  };
}
$('fp-composer').addEventListener('input', metaInput('composer'));
$('fp-key').addEventListener('input', metaInput('key'));
['fp-composer', 'fp-key'].forEach((id) => $(id).addEventListener('change', () => { if (fpDoc) flushNotes(fpDoc); }));
on('doc-activated', () => { if (isFilePopOpen()) { if (S.doc) openFilePop(); else closeFilePop(); } });
$('fp-tag-input').addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ',') && S.doc) {
    e.preventDefault();
    const tags = e.target.value.split(/[,#]+/).map((t) => t.trim()).filter(Boolean);
    let added = false;
    for (const t of tags) if (!S.doc.notes.meta.tags.includes(t)) { S.doc.notes.meta.tags.push(t); added = true; }
    e.target.value = '';
    if (added) { markNotesChanged(S.doc); renderTags(); }
  }
});
$('fp-reveal').addEventListener('click', () => { if (S.doc) backend.reveal(S.doc.path).catch(() => toast('Could not open the folder')); });
// =====================================================================
// Print and export menu
// =====================================================================
const printMenu = $('print-menu');
const btnPrint = $('btn-print');
export const isPrintMenuOpen = () => !printMenu.classList.contains('hidden');
export function openPrintMenu() {
  const doc = S.doc;
  if (!doc) return;
  const hasScribbles = Object.values(doc.notes.scribbles || {}).some((l) => l && l.length);
  $('pm-export-pdf').disabled = !hasScribbles;
  $('pm-export-pdf').title = hasScribbles ? '' : 'Add scribbles first';
  printMenu.classList.remove('hidden');
  btnPrint.setAttribute('aria-expanded', 'true');
  const r = btnPrint.getBoundingClientRect();
  printMenu.style.left = `${Math.max(12, Math.min(innerWidth - printMenu.offsetWidth - 12, r.right - printMenu.offsetWidth))}px`;
  printMenu.style.top = `${r.bottom + 10}px`;
  S.hudDismissed = false; S.hudShown = true;
  updateHud();
}
export function closePrintMenu() {
  if (!isPrintMenuOpen()) return;
  printMenu.classList.add('hidden');
  btnPrint.setAttribute('aria-expanded', 'false');
  scheduleHudHide();
  updateHud();
}
btnPrint.addEventListener('click', () => (isPrintMenuOpen() ? closePrintMenu() : openPrintMenu()));
printMenu.addEventListener('mousedown', (e) => e.stopPropagation());
document.addEventListener('mousedown', (e) => {
  if (isPrintMenuOpen() && !e.target.closest('#print-menu, #btn-print')) closePrintMenu();
});
$('pm-print').addEventListener('click', async () => {
  closePrintMenu();
  const { printDoc } = await import('./viewer.js');
  printDoc();
});
$('pm-export-bundle').addEventListener('click', async () => {
  const doc = S.doc;
  if (!doc) return;
  closePrintMenu();
  doc.notesWritten = true;
  markNotesChanged(doc);
  await flushNotes(doc);
  try {
    const where = await backend.exportBundle(doc.fingerprint, doc.path, `${doc.name.replace(/\.pdf$/i, '')}.nishpdf`);
    if (where) toast('Exported the NiSH bundle');
  } catch (err) {
    console.error(err);
    toast('Could not export the bundle');
  }
});
$('pm-export-pdf').addEventListener('click', async () => {
  closePrintMenu();
  const { exportScribbledPdf } = await import('./scribble.js');
  exportScribbledPdf();
});

// =====================================================================
// Change bindings
// =====================================================================
let listening = null; // { action, index } index = -1 adds a key
let conflict = null;  // { action, index, combo, other }

export function openBindings() {
  $('bindings-backdrop').classList.remove('hidden');
  $('bindings-search').value = '';
  listening = null; conflict = null;
  renderBindings();
  setTimeout(() => $('bindings-search').focus(), 20);
}
export function closeBindings() {
  $('bindings-backdrop').classList.add('hidden');
  listening = null; conflict = null;
  refreshBindingHints();
}
export const isBindingsOpen = () => !$('bindings-backdrop').classList.contains('hidden');
export const isBindingsListening = () => isBindingsOpen() && !!listening;

function setKeys(action, keys) {
  S.settings.bindings[action] = keys;
  saveSettings();
}

function renderBindings() {
  const list = $('bindings-list');
  const q = $('bindings-search').value.trim().toLowerCase();
  list.replaceChildren();
  let group = null;
  for (const a of ACTIONS) {
    if (q && !a.label.toLowerCase().includes(q) && !keysFor(a.id).some((k) => prettyCombo(k).toLowerCase().includes(q))) continue;
    if (a.group !== group) { group = a.group; list.append(el('div', { class: 'b-grp', text: group })); }
    const keys = el('span', { class: 'b-keys' });
    const ks = keysFor(a.id);
    ks.forEach((k, i) => {
      const isL = listening && listening.action === a.id && listening.index === i;
      const chip = el('button', { class: `k${isL ? ' listening' : ''}`, type: 'button', 'aria-label': `${a.label}: ${prettyCombo(k)}. Click to change.`, text: isL ? 'Press keys…' : prettyCombo(k) });
      chip.addEventListener('click', () => { listening = { action: a.id, index: i }; conflict = null; renderBindings(); });
      keys.append(chip);
    });
    const addingHere = listening && listening.action === a.id && listening.index === -1;
    if (addingHere) keys.append(el('span', { class: 'k listening', text: 'Press keys…' }));
    else if (ks.length < 3) {
      const add = el('button', { class: 'btn k-add', type: 'button', 'aria-label': `Add a key for ${a.label}` });
      add.append(svgIcon(ICONS.plus));
      add.addEventListener('click', () => { listening = { action: a.id, index: -1 }; conflict = null; renderBindings(); });
      keys.append(add);
    }
    if (!ks.length && !addingHere) keys.prepend(el('span', { class: 'b-note', text: 'No key' }));
    list.append(el('div', { class: 'b-row' }, el('span', { class: 'a', text: a.label }), keys));
    if (conflict && conflict.action === a.id) {
      const otherLabel = ACTIONS.find((x) => x.id === conflict.other)?.label || conflict.other;
      const cancel = el('button', { class: 'btn', type: 'button', text: 'Cancel' });
      cancel.addEventListener('click', () => { conflict = null; listening = null; renderBindings(); });
      const move = el('button', { class: 'btn outline', type: 'button', text: `Move ${prettyCombo(conflict.combo)} here` });
      move.addEventListener('click', () => {
        const c = conflict;
        setKeys(c.other, keysFor(c.other).filter((k) => k !== c.combo));
        applyCombo(c.action, c.index, c.combo);
        conflict = null; listening = null;
        renderBindings();
      });
      const warn = svgIcon('<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/>');
      list.append(el('div', { class: 'b-conflict', role: 'alert' }, warn, el('span', { class: 'flex1', text: `${prettyCombo(conflict.combo)} is already used by ${otherLabel}.` }), cancel, move));
    }
  }
}

function applyCombo(action, index, combo) {
  const keys = [...keysFor(action)];
  if (index === -1) { if (!keys.includes(combo)) keys.push(combo); }
  else keys[index] = combo;
  setKeys(action, [...new Set(keys)]);
}

/** Called by the global key handler while a binding chip is listening. */
export function handleBindingKey(e) {
  if (!listening) return false;
  e.preventDefault();
  e.stopPropagation();
  if (e.key === 'Escape') { listening = null; conflict = null; renderBindings(); return true; }
  if (e.key === 'Backspace' || e.key === 'Delete') {
    if (listening.index >= 0) setKeys(listening.action, keysFor(listening.action).filter((_, i) => i !== listening.index));
    listening = null; renderBindings(); return true;
  }
  const combo = comboFromEvent(e);
  if (!combo) return true;
  const other = ACTIONS.find((a) => a.id !== listening.action && keysFor(a.id).includes(combo));
  if (other) {
    conflict = { action: listening.action, index: listening.index, combo, other: other.id };
    renderBindings();
    return true;
  }
  applyCombo(listening.action, listening.index, combo);
  listening = null;
  renderBindings();
  return true;
}

$('bindings-search').addEventListener('input', renderBindings);
$('bindings-search').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeBindings(); } e.stopPropagation(); });
$('bindings-close').addEventListener('click', closeBindings);
$('bindings-done').addEventListener('click', closeBindings);
$('bindings-reset').addEventListener('click', () => { S.settings.bindings = {}; saveSettings(); listening = null; conflict = null; renderBindings(); toast('All keys are back to their defaults'); });
$('bindings-backdrop').addEventListener('mousedown', (e) => { if (e.target.id === 'bindings-backdrop') closeBindings(); });

// =====================================================================
// Metronome (Web Audio look-ahead scheduler)
// =====================================================================
const TIME_SIGS = [4, 3, 2, 6];
const metro = { playing: false, bpm: 90, sig: 0, beat: 0, ctx: null, next: 0, timer: null, taps: [] };

function buildDots() {
  const box = $('metro-dots');
  box.replaceChildren();
  for (let i = 0; i < TIME_SIGS[metro.sig]; i++) box.append(el('span', { class: 'metro-dot' }));
  $('metro-sig').textContent = `${TIME_SIGS[metro.sig]}/4`;
  $('metro-bpm-val').textContent = `${metro.bpm} BPM`;
}
function flashDot(i) {
  $('metro-dots').querySelectorAll('.metro-dot').forEach((d, idx) => {
    d.classList.remove('beat-accent', 'beat-regular');
    if (idx === i) d.classList.add(i === 0 ? 'beat-accent' : 'beat-regular');
  });
}
function click(i, t) {
  const osc = metro.ctx.createOscillator();
  const g = metro.ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(i === 0 ? 1280 : 860, t);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(i === 0 ? 0.34 : 0.22, t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
  osc.connect(g); g.connect(metro.ctx.destination);
  osc.start(t); osc.stop(t + 0.05);
  setTimeout(() => { if (metro.playing) flashDot(i); }, Math.max(0, (t - metro.ctx.currentTime) * 1000));
}
function tick() {
  if (!metro.playing) return;
  const spb = 60 / metro.bpm;
  while (metro.next < metro.ctx.currentTime + 0.1) {
    click(metro.beat, metro.next);
    metro.next += spb;
    metro.beat = (metro.beat + 1) % TIME_SIGS[metro.sig];
  }
}
export function stopMetronome() { if (metro.playing) toggleMetronome(); }
export function toggleMetronome() {
  if (metro.playing) {
    metro.playing = false;
    clearInterval(metro.timer);
    dom.metro.classList.remove('is-playing');
    $('metro-play').setAttribute('aria-pressed', 'false');
    $('metro-play').setAttribute('aria-label', 'Start metronome');
    flashDot(-1);
    return;
  }
  metro.ctx ||= new AudioContext();
  if (metro.ctx.state === 'suspended') metro.ctx.resume();
  metro.playing = true;
  metro.beat = 0;
  metro.next = metro.ctx.currentTime + 0.04;
  dom.metro.classList.add('is-playing', 'expanded');
  $('metro-play').setAttribute('aria-pressed', 'true');
  $('metro-play').setAttribute('aria-label', 'Stop metronome');
  metro.timer = setInterval(tick, 25);
  tick();
}
dom.metro.addEventListener('mousedown', (e) => e.stopPropagation());
$('metro-play').addEventListener('click', toggleMetronome);
$('metro-dec').addEventListener('click', () => { metro.bpm = Math.max(40, metro.bpm - 2); buildDots(); });
$('metro-inc').addEventListener('click', () => { metro.bpm = Math.min(240, metro.bpm + 2); buildDots(); });
$('metro-sig').addEventListener('click', () => { metro.sig = (metro.sig + 1) % TIME_SIGS.length; metro.beat = 0; buildDots(); });
$('metro-tap').addEventListener('click', () => {
  const now = performance.now();
  metro.taps = metro.taps.filter((t) => now - t < 2500);
  metro.taps.push(now);
  if (metro.taps.length >= 2) {
    const avg = (metro.taps[metro.taps.length - 1] - metro.taps[0]) / (metro.taps.length - 1);
    metro.bpm = Math.max(40, Math.min(240, Math.round(60000 / avg)));
    buildDots();
  }
});
buildDots();

// =====================================================================
// Laser pointer: hold to show, quick tap to toggle
// =====================================================================
const laserCanvas = $('laser-canvas');
export function syncLaser() {
  const active = laserActive();
  document.body.classList.toggle('laser-active', active);
  if (active) {
    clearHudTimer();
    S.hudShown = false; S.hudHovered = false;
    closeFilePop();
    emit('laser-on');
  }
  updateHud();
}
on('laser-off', () => { S.laserToggled = false; S.laserHeld = false; syncLaser(); });

export function laserKeyDown(e, combo) {
  if (e.repeat || S.laserHeld) return;
  S.laserHeld = true;
  S.laserKey = combo;
  S.laserDownAt = performance.now();
  syncLaser();
}
export function laserKeyUp(e) {
  if (!S.laserHeld) return false;
  const k = comboFromEvent(e) || '';
  const base = (S.laserKey || '').split('+').pop();
  if (k.split('+').pop() !== base) return false;
  const held = performance.now() - S.laserDownAt;
  S.laserHeld = false;
  if (held < 260) S.laserToggled = !S.laserToggled;
  syncLaser();
  return true;
}

export function resizeLaserCanvas() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  laserCanvas.width = Math.round(innerWidth * dpr);
  laserCanvas.height = Math.round(innerHeight * dpr);
  laserCanvas.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
}
function laserLoop() {
  const ctx = laserCanvas.getContext('2d');
  const now = performance.now();
  const active = laserActive();
  if (active || S.laserTrail.length) {
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    if (active && S.laserX >= 0) S.laserTrail.push({ x: S.laserX, y: S.laserY, t: now });
    S.laserTrail = S.laserTrail.filter((p) => now - p.t < 240);
    if (S.laserTrail.length > 1) {
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (let i = 1; i < S.laserTrail.length; i++) {
        const p0 = S.laserTrail[i - 1], p1 = S.laserTrail[i];
        const age = (now - p1.t) / 240;
        ctx.strokeStyle = `rgba(255,36,52,${Math.max(0, (1 - age) * 0.55)})`;
        ctx.lineWidth = Math.max(1.5, (1 - age) * 7.5);
        ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.stroke();
      }
    }
    if (active && S.laserX >= 0) {
      const x = S.laserX, y = S.laserY;
      const g = ctx.createRadialGradient(x, y, 0, x, y, 20);
      g.addColorStop(0, 'rgba(255,50,62,.95)'); g.addColorStop(0.28, 'rgba(255,32,48,.52)'); g.addColorStop(1, 'rgba(255,20,38,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, 20, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff1f2'; ctx.beginPath(); ctx.arc(x, y, 3.6, 0, Math.PI * 2); ctx.fill();
    }
  }
  requestAnimationFrame(laserLoop);
}
export function startLaserLoop() { resizeLaserCanvas(); requestAnimationFrame(laserLoop); }
window.addEventListener('resize', resizeLaserCanvas);


// =====================================================================
// Header fits the window: labels fold into icons step by step, then it scrolls sideways
// =====================================================================
const hudWrap = $('top-hud-wrap');
const hudBar = $('top-hud-bar');
// The header is centred over the pages but never runs under the window buttons:
// it gets the room between the left edge (or sidebar) and the buttons, and slides left
// when centring would overlap them.
function fitHud() {
  const island = $('win-island');
  const leftEdge = S.sidebarOpen ? $('sidebar').getBoundingClientRect().right + 12 : 12;
  const rightEdge = innerWidth - (innerWidth - island.offsetLeft) - 12;
  hudWrap.style.maxWidth = `${Math.max(200, rightEdge - leftEdge)}px`;
  hudWrap.classList.remove('c0', 'c1', 'c2', 'c3', 'c4');
  for (const lvl of ['c0', 'c1', 'c2', 'c3', 'c4']) {
    if (hudBar.scrollWidth <= hudBar.clientWidth + 1) break;
    hudWrap.classList.add(lvl);
  }
  const w = hudWrap.offsetWidth, center = hudWrap.offsetLeft; // offsetLeft ignores the -50% translate
  const left = Math.max(leftEdge, Math.min(center - w / 2, rightEdge - w));
  hudWrap.style.setProperty('--hud-shift', `${Math.round(center - w / 2 - left)}px`);
}
let fitRaf = 0;
const scheduleFit = () => { cancelAnimationFrame(fitRaf); fitRaf = requestAnimationFrame(fitHud); };
window.addEventListener('resize', scheduleFit);
new MutationObserver(scheduleFit).observe(document.body, { attributes: true, attributeFilter: ['class'] });
new MutationObserver(() => {
  scheduleFit();
}).observe(dom.docName, { childList: true, characterData: true, subtree: true });
scheduleFit();


// Workspace grid: follows the pages (lined up with A4) or stays still
function syncDeskTabs() {
  for (const b of document.querySelectorAll('#sb-desk [data-desk]')) b.setAttribute('aria-selected', String((b.dataset.desk === 'follow') === S.deskFollow));
}
for (const b of document.querySelectorAll('#sb-desk [data-desk]')) {
  b.addEventListener('click', () => { setDeskFollow(b.dataset.desk === 'follow'); syncDeskTabs(); saveSettings(); });
}
on('settings-loaded', () => { syncDeskTabs(); syncDesk(); });
syncDeskTabs();


// ---------- link scrolling (side by side): button, and a by-distance / by-page choice on hover ----------
const linkBtn = $('btn-link');
const linkPop = $('link-pop');
let linkTimer = null;
export function syncLinkUi() {
  linkBtn.setAttribute('aria-pressed', String(!!S.linkScroll));
  linkBtn.classList.toggle('on', !!S.linkScroll);
  for (const b of linkPop.querySelectorAll('[data-link]')) b.setAttribute('aria-selected', String(b.dataset.link === S.linkMode));
}
export function toggleLinkScroll() {
  if (docsInView().length < 2) { toast('Link scrolling needs two or more files side by side'); return; }
  S.linkScroll = !S.linkScroll;
  syncLinkUi();
  toast(S.linkScroll ? `Scrolling linked, by ${S.linkMode === 'pages' ? 'page' : 'distance'}` : 'Scrolling unlinked');
}
function showLinkPop() {
  clearTimeout(linkTimer);
  syncLinkUi();
  hideTooltip();
  linkPop.classList.remove('hidden');
  const r = linkBtn.getBoundingClientRect();
  linkPop.style.left = `${Math.round(Math.max(12, Math.min(innerWidth - linkPop.offsetWidth - 12, r.left + r.width / 2 - linkPop.offsetWidth / 2)))}px`;
  linkPop.style.top = `${Math.round(r.bottom + 10)}px`;
  updateHud();
}
function hideLinkPop(now = false) {
  clearTimeout(linkTimer);
  const go = () => { if (linkPop.classList.contains('hidden')) return; linkPop.classList.add('hidden'); scheduleHudHide(); updateHud(); };
  if (now) go(); else linkTimer = setTimeout(go, 450);
}
linkBtn.addEventListener('mouseenter', () => { clearTimeout(linkTimer); if (linkPop.classList.contains('hidden')) linkTimer = setTimeout(showLinkPop, 220); });
linkBtn.addEventListener('mouseleave', () => { if (!linkPop.matches(':hover')) hideLinkPop(); });
linkPop.addEventListener('mouseenter', () => clearTimeout(linkTimer));
linkPop.addEventListener('mouseleave', () => hideLinkPop());
for (const b of linkPop.querySelectorAll('[data-link]')) {
  b.addEventListener('click', () => { S.linkMode = b.dataset.link; syncLinkUi(); saveSettings(); });
}
on('docs-changed', () => { if (docsInView().length < 2 && S.linkScroll) { S.linkScroll = false; } syncLinkUi(); });
on('settings-loaded', syncLinkUi);
syncLinkUi();


// ---------- sidebar: a click on the pages closes it; the left edge peeks an icon to open it ----------
on('workspace-click', () => { if (S.sidebarOpen) setSidebar(false); });
const peek = $('sb-peek');
peek.append($('btn-sidebar').querySelector('svg').cloneNode(true));
peek.addEventListener('click', () => { hidePeek(true); setSidebar(true); });
let peekTimer = null;
function showPeek(y) {
  clearTimeout(peekTimer);
  peek.style.top = `${Math.round(Math.max(70, Math.min(innerHeight - 60, y - 20)))}px`;
  peek.classList.add('show');
}
function hidePeek(now = false) {
  clearTimeout(peekTimer);
  if (now) peek.classList.remove('show');
  else peekTimer = setTimeout(() => peek.classList.remove('show'), 350);
}
window.addEventListener('mousemove', (e) => {
  if (S.sidebarOpen || e.buttons || S.scribbling || document.body.classList.contains('viewport-panning')) { if (peek.classList.contains('show')) hidePeek(true); return; }
  if (e.target === peek || peek.contains(e.target)) { clearTimeout(peekTimer); return; }
  if (e.clientX <= 24 && e.clientY > 60) { if (!peek.classList.contains('show')) showPeek(e.clientY); else clearTimeout(peekTimer); }
  else if (peek.classList.contains('show') && e.clientX > 70) hidePeek();
}, { passive: true });
document.documentElement.addEventListener('mouseleave', () => hidePeek());
