// Documents, page rendering, zoom, navigation, sheet reader, find, links, loupe,
// magnifier copy and printing.
import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';
import { backend } from './backend.js';
import { S, REMEMBER_PAGE_MIN_PAGES } from './state.js';
import { $, clamp, debounce, toast, fileNameOf, sha256Hex } from './util.js';
import { on, emit } from './bus.js';
import { loadNotesFor, markNotesChanged, flushNotes, addRecent, removeRecent } from './library.js';
import { drawStrokes } from './scribble-draw.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
const ASSET = (p) => new URL(`../vendor/pdfjs/${p}`, import.meta.url).href;

// =====================================================================
// Panes: up to four files side by side. Each pane has its own scroll, zoom and page;
// the header and every tool act on the active pane (cur). dom.viewport, dom.stage and
// dom.container always point at the active pane.
// =====================================================================
export const MAX_PANES = 4;
const panes = [];
let cur = null;

const dom = {
  get viewport() { return cur.vp; },
  get stage() { return cur.stage; },
  get container() { return cur.container; },
  workspace: $('workspace'),
  dropHint: $('drop-hint'),
  empty: $('empty-state'),
  pagePill: $('page-pill'),
  pageInputWrap: $('page-input-wrap'),
  pageInput: $('page-input'),
  pageInputTotal: $('page-input-total'),
  findBar: $('find-bar'),
  findInput: $('find-input'),
  findCount: $('find-count'),
  zoomPopover: $('zoom-popover'),
  zoomPopoverCanvas: $('zoom-popover-canvas'),
  zoomPopoverMag: $('zoom-popover-mag'),
  lens: $('copy-magnifier-lens'),
  lensCanvas: $('copy-magnifier-canvas'),
  printRoot: $('print-root'),
};

const MAX_CANVAS_PIXELS = 16_000_000;
let activeRenders = 0;
let renderRaf = 0;
let zoomBusyUntil = 0;

const maxRendered = () => (panes.length > 1 ? 10 : 14);

function newPane(el) {
  const p = {
    el, doc: null, vp: el.querySelector('.vp'), stage: el.querySelector('.pages-stage'), container: el.querySelector('.pages-container'),
    near: new Set(), io: null, gen: 0, anchor: null, scrollRaf: 0, last: { top: 0, left: 0 }, syncTo: null,
  };
  el._pane = p;
  p.vp.addEventListener('scroll', () => {
    if (p.scrollRaf) return;
    p.scrollRaf = requestAnimationFrame(() => {
      p.scrollRaf = 0;
      if (p === cur) trackCurrentPage();
      withPane(p, captureAnchor);
      linkFrom(p);
    });
  }, { passive: true });
  addPaneTag(p);
  return p;
}

// Runs fn as if pane p were the active one (used to fit or re-anchor the other panes).
function withPane(p, fn) {
  if (p === cur) return fn();
  const pc = cur, pd = S.doc;
  cur = p; S.doc = p.doc; S.pane = p;
  try { return fn(); } finally { cur = pc; S.doc = pd; S.pane = pc; }
}

cur = newPane(document.querySelector('#workspace > .pane'));
panes.push(cur);
S.pane = cur;
export const paneCount = () => panes.length;
export const docInView = (doc) => panes.some((p) => p.doc === doc);
export const docsInView = () => panes.map((p) => p.doc).filter(Boolean);

const outScale = () => Math.min(window.devicePixelRatio || 1, 2);

// ---------- flipped pages: turned 90/180/270 degrees and/or mirrored, saved per file ----------
export const flipOf = (doc, n) => doc?.notes?.flips?.[n] || null;
const rotOf = (doc, n) => flipOf(doc, n)?.r || 0;
// The page as it is drawn: turned pages swap width and height.
export function dimsOf(doc, n) {
  const d = doc.dims[n - 1] || doc.dims[0];
  return rotOf(doc, n) % 180 ? { w: d.h, h: d.w } : d;
}
function viewportFor(doc, n, page, scale) {
  return page.getViewport({ scale, rotation: ((page.rotate || 0) + rotOf(doc, n)) % 360 });
}
function applyCardFlip(card, doc) {
  const f = flipOf(doc, Number(card.dataset.page));
  card.style.setProperty('--fx', f?.x ? '-1' : '1');
  card.style.setProperty('--fy', f?.y ? '-1' : '1');
}
export const getCard = (n) => dom.container.querySelector(`.page-card[data-page="${n}"]`);
export const zoomLevel = () => (S.doc ? S.doc.view.zoom : 1);

// =====================================================================
// Opening and closing
// =====================================================================
const opening = new Set();

export async function openPath(path, opts = {}) {
  if (!path) return null;
  const key = path.toLowerCase();
  const existing = S.docs.find((d) => d.path.toLowerCase() === key);
  if (existing) { activateDoc(existing); return existing; }
  if (opening.has(key)) return null;
  opening.add(key);
  try {
    if (key.endsWith('.nishpdf')) return await openNishFile(path);
    let bytes;
    try {
      bytes = await backend.readFileBytes(path);
    } catch (_) {
      toast(`Could not find ${fileNameOf(path)}`);
      if (opts.fromRecent) { removeRecent(path); emit('recent-changed'); }
      return null;
    }
    return await openBytes(bytes, path);
  } finally {
    opening.delete(key);
  }
}

async function openNishFile(path) {
  if (await backend.isZip(path)) {
    try {
      const pdfPath = await backend.importBundle(path);
      toast('Imported NiSH bundle');
      return openPath(pdfPath);
    } catch (_) {
      toast('Could not open this NiSH bundle');
      return null;
    }
  }
  try {
    const n = JSON.parse(await backend.readText(path));
    if (n.lastPath && (await backend.fileExists(n.lastPath))) return openPath(n.lastPath);
    toast(`Can't find ${n.fileName || 'the PDF'} for these notes`);
  } catch (_) {
    toast('This is not a NiSH file');
  }
  return null;
}

async function openBytes(bytes, path) {
  const fingerprint = await sha256Hex(bytes);
  const same = S.docs.find((d) => d.fingerprint === fingerprint);
  if (same) { activateDoc(same); return same; }
  const name = fileNameOf(path);

  let cancelled = false;
  const task = pdfjsLib.getDocument({
    data: bytes.slice(),
    cMapUrl: ASSET('cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: ASSET('standard_fonts/'),
    wasmUrl: ASSET('wasm/'),
    iccUrl: ASSET('iccs/'),
    isEvalSupported: false,
    enableXfa: false,
  });
  task.onPassword = (update, reason) => {
    askPassword(name, reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD).then((pw) => {
      if (pw == null) { cancelled = true; task.destroy(); } else update(pw);
    });
  };
  let pdf;
  try {
    pdf = await task.promise;
  } catch (err) {
    if (!cancelled) { console.error(err); toast(`Could not open ${name}`); }
    return null;
  }

  const p1 = await pdf.getPage(1);
  const v1 = p1.getViewport({ scale: 1 });
  const doc = {
    path, name, bytes, size: bytes.byteLength, fingerprint, pdf,
    numPages: pdf.numPages,
    dims: Array.from({ length: pdf.numPages }, () => ({ w: v1.width, h: v1.height })),
    text: new Array(pdf.numPages),
    outline: null,
    notes: null,
    notesWritten: false,
    view: { zoom: 1, layout: 'column', lastPaged: 'double', sheet: false, sheetStep: 0, page: 1, anchor: null, fitMemory: null, initialized: false, lastTurnedSlot: -1 },
    history: [], future: [],
  };
  const { notes, carried, existed } = await loadNotesFor(doc);
  doc.notes = notes;
  doc.notesWritten = existed || carried;
  if (!notes.meta.composer) {
    try {
      const info = (await pdf.getMetadata())?.info || {};
      if (info.Author) notes.meta.composer = String(info.Author);
    } catch (_) {}
  }
  if (carried) markNotesChanged(doc);

  S.docs.push(doc);
  addRecent(doc);
  emit('recent-changed');
  emit('docs-changed');
  if (S.docs.length >= 2 && !S.sidebarOpen) emit('request-sidebar', true);
  activateDoc(doc, { carried });
  loadAllDims(doc);
  loadOutline(doc);
  return doc;
}

export function activateDoc(doc, opts = {}) {
  muteLink(500);
  const shown = panes.find((p) => p.doc === doc);
  if (shown && shown !== cur) { focusPane(shown); return; }
  if (S.doc === doc && doc.view.initialized) return;
  if (S.doc && S.doc !== doc) {
    saveViewState(S.doc);
    flushNotes(S.doc);
  }
  closeLoupe();
  exitCopyCaptureMode(true);
  emit('doc-switching', S.doc);
  if (S.doc && S.doc !== doc) $('toast').classList.remove('visible');
  clearAllHighlights();
  S.doc = doc;
  cur.doc = doc;
  find.matches = []; find.index = -1;

  const v = doc.view;
  const first = !v.initialized;
  if (first) {
    v.initialized = true;
    v.zoom = computeFitZoom(doc);
  }
  buildLayout();
  if (first) {
    const resume = doc.numPages >= REMEMBER_PAGE_MIN_PAGES && doc.notes.lastPage > 1 && doc.notes.lastPage <= doc.numPages;
    if (resume) {
      v.page = doc.notes.lastPage;
      centerContainerInViewport('page');
      toast(`Back where you left off · page ${doc.notes.lastPage}`, {
        action: { label: 'Go to start', run: () => goToPage(1, { instant: true }) },
      });
    } else {
      centerContainerInViewport('top');
      if (opts.carried) toast('Notes carried over from an earlier version of this file');
    }
    doc.history = [snapshot()];
    doc.future = [];
  } else if (v.anchor) {
    cur.anchor = { ...v.anchor };
    restoreAnchor();
  }
  syncPaneMarks();
  backend.setTitle(`${doc.name} — NiSH PDF Viewer`).catch(() => {});
  emit('doc-activated', doc);
  emit('page-changed');
  if (S.findOpen && dom.findInput.value.trim()) runSearch(dom.findInput.value.trim(), false);
  scheduleRender();
}

function saveViewState(doc) {
  captureAnchor();
  doc.view.anchor = cur.anchor ? { ...cur.anchor } : null;
}

export async function closeDoc(doc = S.doc) {
  if (!doc) return;
  await flushNotes(doc);
  emit('doc-closing', doc);
  const idx = S.docs.indexOf(doc);
  if (idx >= 0) S.docs.splice(idx, 1);
  const pane = panes.find((p) => p.doc === doc);
  if (pane && panes.length > 1) {
    dropPane(pane);
  } else if (pane) {
    S.doc = null;
    pane.doc = null;
    const next = S.docs[Math.min(idx, S.docs.length - 1)];
    if (next) activateDoc(next);
    else showEmpty();
  }
  try { await doc.pdf.destroy(); } catch (_) {}
  emit('docs-changed');
}

function showEmpty() {
  cur.gen++;
  if (cur.io) cur.io.disconnect();
  cur.near.clear();
  cur.doc = null;
  if (dom.empty.parentElement !== cur.stage) cur.stage.append(dom.empty);
  dom.container.replaceChildren();
  dom.container.classList.remove('sheet-spread', 'layout-row', 'layout-half');
  dom.stage.classList.remove('has-document');
  dom.empty.style.display = 'flex';
  closeFind();
  backend.setTitle('NiSH PDF Viewer').catch(() => {});
  emit('doc-activated', null);
  emit('page-changed');
}

export function moveDoc(from, to) {
  if (from === to || from < 0 || to < 0 || from >= S.docs.length || to > S.docs.length) return;
  const [d] = S.docs.splice(from, 1);
  S.docs.splice(to > from ? to - 1 : to, 0, d);
  emit('docs-changed');
}

// ---------- password prompt ----------
function askPassword(name, wrong) {
  return new Promise((resolve) => {
    const back = $('password-backdrop');
    const form = $('password-modal');
    const input = $('password-input');
    $('password-text').textContent = wrong ? `That password didn't work for ${name}. Try again.` : `${name} is protected. Enter its password to open it.`;
    input.value = '';
    back.classList.remove('hidden');
    setTimeout(() => input.focus(), 20);
    const done = (val) => {
      back.classList.add('hidden');
      form.onsubmit = null;
      $('password-cancel').onclick = null;
      resolve(val);
    };
    form.onsubmit = (e) => { e.preventDefault(); done(input.value); };
    $('password-cancel').onclick = () => done(null);
    input.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); done(null); } };
  });
}

// ---------- page sizes, loaded in the background ----------
async function loadAllDims(doc) {
  let changed = false;
  for (let p = 2; p <= doc.numPages; p++) {
    if (!S.docs.includes(doc)) return;
    try {
      const page = await doc.pdf.getPage(p);
      const vp = page.getViewport({ scale: 1 }); // unturned size; dimsOf() applies turns
      const d = doc.dims[p - 1];
      if (Math.abs(d.w - vp.width) > 0.5 || Math.abs(d.h - vp.height) > 0.5) {
        doc.dims[p - 1] = { w: vp.width, h: vp.height };
        changed = true;
      }
    } catch (_) {}
    if (p % 64 === 0) await new Promise((r) => setTimeout(r, 0));
  }
  if (changed && S.doc === doc) keepPageInPlace(resizeCards);
}

// ---------- bookmarks (PDF outline) ----------
async function resolveDestPage(doc, dest) {
  try {
    const explicit = typeof dest === 'string' ? await doc.pdf.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || !explicit.length) return null;
    const ref = explicit[0];
    if (ref && typeof ref === 'object') return (await doc.pdf.getPageIndex(ref)) + 1;
    if (Number.isInteger(ref)) return ref + 1;
  } catch (_) {}
  return null;
}

async function loadOutline(doc) {
  let outline = [];
  try {
    const raw = await doc.pdf.getOutline();
    const flat = [];
    const walk = (items, depth) => {
      for (const it of items || []) {
        flat.push({ title: (it.title || '').trim() || 'Untitled', dest: it.dest, url: it.url, depth: Math.min(depth, 2) });
        if (it.items && it.items.length) walk(it.items, depth + 1);
      }
    };
    walk(raw, 0);
    outline = await Promise.all(flat.map(async (b) => ({
      title: b.title, depth: b.depth, url: b.url || null,
      page: b.dest ? await resolveDestPage(doc, b.dest) : null,
    })));
  } catch (_) {}
  doc.outline = outline;
  emit('outline-loaded', doc);
}

export async function navigateDest(dest) {
  if (!S.doc) return;
  const page = await resolveDestPage(S.doc, dest);
  if (page) { pushHistory(); goToPage(page, { instant: true, forcePill: true }); pushHistory(); }
}

// =====================================================================
// Layout and lazy rendering
// =====================================================================
// Remembers which point of the document sits in the middle of the workspace, so a
// window resize or the sidebar opening keeps the page where the eye was.
function captureAnchor() {
  if (!S.doc || !dom.container.offsetWidth) return;
  cur.anchor = {
    cx: (dom.viewport.scrollLeft + dom.viewport.clientWidth / 2 - dom.container.offsetLeft) / dom.container.offsetWidth,
    cy: (dom.viewport.scrollTop + dom.viewport.clientHeight / 2 - dom.container.offsetTop) / Math.max(1, dom.container.offsetHeight),
  };
}
function restoreAnchor() {
  const anchor = cur.anchor;
  if (!S.doc || !anchor) return;
  dom.viewport.scrollLeft = dom.container.offsetLeft + anchor.cx * dom.container.offsetWidth - dom.viewport.clientWidth / 2;
  dom.viewport.scrollTop = dom.container.offsetTop + anchor.cy * dom.container.offsetHeight - dom.viewport.clientHeight / 2;
}
export function preserveCenter(fn) {
  for (const p of panes) withPane(p, captureAnchor);
  fn();
  syncViewportSizeVars();
  for (const p of panes) withPane(p, restoreAnchor);
  scheduleRender();
}

// Each pane carries its own size, which the page stage uses for its scroll margins.
export function syncViewportSizeVars() {
  for (const p of panes) {
    p.vp.style.setProperty('--vp-w', `${p.vp.clientWidth || innerWidth}px`);
    p.vp.style.setProperty('--vp-h', `${p.vp.clientHeight || innerHeight}px`);
  }
}

function buildLayout() {
  const p = cur;
  p.gen++;
  if (p.io) p.io.disconnect();
  p.near.clear();
  for (const c of dom.container.children) c._task?.cancel();
  dom.container.replaceChildren();
  const doc = S.doc;
  if (!doc) return;
  dom.stage.classList.add('has-document');
  dom.empty.style.display = 'none';
  const layout = layoutOf(doc);
  let pages, half = false;
  if (doc.view.sheet) {
    const f = framePages(doc, doc.view.sheetStep);
    pages = f.pages; half = f.half;
  } else {
    pages = Array.from({ length: doc.numPages }, (_, i) => i + 1);
  }
  dom.container.classList.toggle('sheet-spread', doc.view.sheet && !half && pages.length === 2);
  dom.container.classList.toggle('layout-row', layout === 'row');
  dom.container.classList.toggle('layout-half', half);
  const frag = document.createDocumentFragment();
  pages.forEach((n, slot) => {
    const card = makeCard(doc, n);
    if (half) card.classList.add(slot === 0 ? 'half-bottom' : 'half-top');
    if (doc.view.sheet && slot === doc.view.lastTurnedSlot) card.classList.add('sheet-turn-flash');
    frag.append(card);
  });
  doc.view.lastTurnedSlot = -1;
  dom.container.append(frag);
  p.io = new IntersectionObserver((entries) => {
    for (const e of entries) { if (e.isIntersecting) p.near.add(e.target); else p.near.delete(e.target); }
    scheduleRender();
  }, { root: p.vp, rootMargin: '1000px 400px' });
  for (const c of dom.container.children) p.io.observe(c);
  emit('cards-built');
}

const CARD_HTML =
  '<div class="pdf-contrast-layer"><div class="pdf-dark-layer"><canvas class="pdf-canvas" width="0" height="0"></canvas></div></div>' +
  '<div class="paper-texture-layer"></div><canvas class="scribble-canvas" width="0" height="0"></canvas>' +
  '<div class="textLayer"></div><div class="link-layer"></div>';

function makeCard(doc, n) {
  const card = document.createElement('div');
  card.className = 'page-card';
  card.dataset.page = String(n);
  card._doc = doc;
  card.innerHTML = CARD_HTML;
  applyCardFlip(card, doc);
  card._zoom = null;
  sizeCard(card, doc);
  return card;
}

function sizeCard(card, doc) {
  const z = doc.view.zoom;
  const d = dimsOf(doc, Number(card.dataset.page));
  card.style.width = `${Math.max(1, Math.round(d.w * z))}px`;
  card.style.height = `${Math.max(1, Math.round(d.h * z))}px`;
  card.style.setProperty('--scale-factor', String(z));
}

function resizeCards() {
  if (!S.doc) return;
  for (const c of dom.container.children) sizeCard(c, S.doc);
  emit('cards-resized');
}

// Runs fn (which changes page sizes) and scrolls so the current page stays put on screen.
function keepPageInPlace(fn) {
  const doc = S.doc;
  const before = getCard(doc.view.page)?.getBoundingClientRect();
  fn();
  const after = getCard(doc.view.page)?.getBoundingClientRect();
  if (before && after) {
    dom.viewport.scrollLeft += (after.left + after.width / 2) - (before.left + before.width / 2);
    dom.viewport.scrollTop += after.top - before.top;
  }
  scheduleRender();
}


// ---------- appearance baked into the page pixels ----------
// Dark mode and Reduce contrast are applied to each page's canvas after it is drawn,
// instead of CSS filters on the page layers. WebView2 sometimes skipped those filters on
// freshly drawn pages, so a few pages showed dark and the rest light.
export function lookKey() { return `${S.mode === 'dark' ? 'dark' : 'paper'}${S.reduceContrast ? '+rc' : ''}`; }

export function applyLook(canvas) {
  const dark = S.mode === 'dark', rc = S.reduceContrast;
  if ((!dark && !rc) || !canvas.width) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (dark) {
    ctx.globalCompositeOperation = 'copy';
    ctx.filter = 'invert(0.92) hue-rotate(180deg)';
    ctx.drawImage(canvas, 0, 0);
    ctx.filter = 'none';
  }
  if (rc) {
    // Clip every channel to 8%-92%: min() with light grey, then max() with dark grey.
    ctx.globalCompositeOperation = 'darken';
    ctx.fillStyle = 'rgb(235,235,235)';
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighten';
    ctx.fillStyle = 'rgb(20,20,20)';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.restore();
}

// Called after the mode or Reduce contrast changes: pages are redrawn nearest first,
// the old picture stays until the new one is ready.
on('appearance-changed', () => scheduleRender());

export function scheduleRender() {
  if (renderRaf) return;
  renderRaf = requestAnimationFrame(() => { renderRaf = 0; pump(); });
}

function pump() {
  const now = performance.now();
  if (now < zoomBusyUntil) { setTimeout(scheduleRender, zoomBusyUntil - now + 10); return; }
  const look = lookKey();
  for (const p of [cur, ...panes.filter((q) => q !== cur)]) {
    const doc = p.doc;
    if (!doc) continue;
    const z = doc.view.zoom;
    const vr = p.vp.getBoundingClientRect();
    const cy = vr.top + vr.height / 2;
    const cx = vr.left + vr.width / 2;
    const todo = [...p.near]
      .filter((c) => c.isConnected && (c._zoom !== z || c._look !== look) && !c._busy)
      .map((c) => {
        const r = c.getBoundingClientRect();
        return { c, d: Math.hypot((r.top + r.bottom) / 2 - cy, ((r.left + r.right) / 2 - cx) * 0.3) };
      })
      .sort((a, b) => a.d - b.d);
    while (activeRenders < 2 && todo.length) renderCard(todo.shift().c, p);
    trimRendered(p);
  }
}

async function renderCard(card, p = cur) {
  const doc = p.doc;
  const gen = p.gen;
  const z = doc.view.zoom;
  const n = Number(card.dataset.page);
  card._busy = true;
  activeRenders++;
  try {
    const page = await doc.pdf.getPage(n);
    if (gen !== p.gen || !card.isConnected) return;
    const base = viewportFor(doc, n, page, z);
    let os = outScale();
    if (base.width * base.height * os * os > MAX_CANVAS_PIXELS) os = Math.sqrt(MAX_CANVAS_PIXELS / (base.width * base.height));
    const vp = viewportFor(doc, n, page, z * os);
    const canvas = document.createElement('canvas');
    canvas.className = 'pdf-canvas';
    canvas.width = Math.max(1, Math.ceil(vp.width));
    canvas.height = Math.max(1, Math.ceil(vp.height));
    const ctx = canvas.getContext('2d', { alpha: false });
    const task = page.render({ canvasContext: ctx, viewport: vp, background: '#ffffff' });
    card._task = task;
    await task.promise;
    card._task = null;
    if (gen !== p.gen || !card.isConnected || doc.view.zoom !== z) return;
    const look = lookKey();
    applyLook(canvas);
    const old = card.querySelector('.pdf-canvas');
    old.replaceWith(canvas);
    old.width = 0; old.height = 0;
    const restyleOnly = card._zoom === z;
    card._zoom = z;
    card._look = look;
    if (restyleOnly) return; // same size: text layer, links and highlights are still right

    const tdiv = card.querySelector('.textLayer');
    let tc = doc.text[n - 1];
    if (!tc) {
      tc = await page.getTextContent();
      doc.text[n - 1] = tc;
    }
    if (gen !== p.gen || doc.view.zoom !== z || !card.isConnected) return;
    tdiv.replaceChildren();
    const tl = new pdfjsLib.TextLayer({ textContentSource: tc, container: tdiv, viewport: base });
    card._textLayer = tl;
    await tl.render().catch(() => {});
    const eoc = document.createElement('div');
    eoc.className = 'endOfContent';
    tdiv.append(eoc);
    if (!card._links) buildLinks(card, page);
    if (doc === S.doc) applyHighlights(card);
    emit('card-rendered', card);
  } catch (err) {
    if (err?.name !== 'RenderingCancelledException') console.warn('Render failed on page', n, err);
  } finally {
    card._busy = false;
    activeRenders--;
    scheduleRender();
  }
}

function trimRendered(p) {
  const all = [...p.container.children];
  let excess = all.filter((c) => c._zoom != null).length - maxRendered();
  if (excess <= 0) return;
  for (const c of all) {
    if (excess <= 0) break;
    if (c._zoom != null && !p.near.has(c) && !c._busy) { unrenderCard(c); excess--; }
  }
}

function unrenderCard(c) {
  const cv = c.querySelector('.pdf-canvas');
  cv.width = 0; cv.height = 0;
  c.querySelector('.textLayer').replaceChildren();
  c._textLayer = null;
  c._zoom = null;
  c._look = null;
  emit('card-unrendered', c);
}

// ---------- links inside the PDF ----------
async function buildLinks(card, page) {
  card._links = true;
  let annots = [];
  try { annots = await page.getAnnotations({ intent: 'display' }); } catch (_) { return; }
  const layer = card.querySelector('.link-layer');
  const vp1 = viewportFor(card._doc || S.doc, Number(card.dataset.page), page, 1);
  for (const a of annots) {
    if (a.subtype !== 'Link') continue;
    const url = a.url || a.unsafeUrl || null;
    const dest = a.dest || null;
    if (!url && !dest) continue;
    const [ax, ay] = vp1.convertToViewportPoint(a.rect[0], a.rect[1]);
    const [bx, by] = vp1.convertToViewportPoint(a.rect[2], a.rect[3]);
    const x = Math.min(ax, bx), y = Math.min(ay, by);
    const w = Math.abs(bx - ax), h = Math.abs(by - ay);
    const link = document.createElement('a');
    link.href = '#';
    link.title = url || 'Go to page';
    link.style.left = `${(x / vp1.width) * 100}%`;
    link.style.top = `${(y / vp1.height) * 100}%`;
    link.style.width = `${(w / vp1.width) * 100}%`;
    link.style.height = `${(h / vp1.height) * 100}%`;
    link.addEventListener('mousedown', (e) => e.stopPropagation());
    link.addEventListener('click', (e) => {
      e.preventDefault();
      if (url) backend.openUrl(url).catch(() => toast('Only web links can open'));
      else navigateDest(dest);
    });
    layer.append(link);
  }
}

// =====================================================================
// Zoom, fit and centering
// =====================================================================
export function computeFitZoom(doc = S.doc) {
  if (!doc) return 1;
  const availW = Math.max(240, (dom.viewport.clientWidth || innerWidth) - 96);
  const availH = Math.max(240, (dom.viewport.clientHeight || innerHeight) - 96);
  if (doc.view.sheet) {
    const f = framePages(doc, doc.view.sheetStep);
    const ds = f.pages.map((n) => dimsOf(doc, n));
    const totalW = f.half ? Math.max(...ds.map((d) => d.w)) : ds.reduce((a, d) => a + d.w, 0) + 4 * (ds.length - 1);
    const maxH = Math.max(...ds.map((d) => d.h));
    return clamp(Math.min(availW / totalW, availH / maxH), 0.25, 3);
  }
  const d = dimsOf(doc, doc.view.page);
  return clamp(Math.min(availW / d.w, availH / d.h), 0.25, 3);
}

export function centerContainerInViewport(mode = 'page') {
  const doc = S.doc;
  if (!doc) return;
  const vpW = dom.viewport.clientWidth, vpH = dom.viewport.clientHeight;
  const cLeft = dom.container.offsetLeft, cTop = dom.container.offsetTop;
  const cW = dom.container.offsetWidth, cH = dom.container.offsetHeight;
  let left = Math.max(0, cLeft + (cW - vpW) / 2);
  let top = Math.max(0, cTop - 44);
  if (mode === 'center' || doc.view.sheet) {
    top = Math.max(0, cTop + (cH - vpH) / 2);
  } else if (mode === 'page') {
    const card = getCard(doc.view.page);
    if (card) {
      const ct = cTop + card.offsetTop;
      top = card.offsetHeight < vpH - 64 ? Math.max(0, ct - (vpH - card.offsetHeight) / 2) : Math.max(0, ct - 44);
      left = Math.max(0, cLeft + card.offsetLeft + (card.offsetWidth - vpW) / 2);
    }
  }
  dom.viewport.scrollLeft = left;
  dom.viewport.scrollTop = top;
}

export function setZoom(newZoom, opts = {}) {
  const doc = S.doc;
  if (!doc) return;
  const z = clamp(Math.round(newZoom * 1000) / 1000, 0.25, 4);
  if (Math.abs(z - doc.view.zoom) < 0.001) return;
  if (!opts.keepFitMemory) doc.view.fitMemory = null;
  const vr = dom.viewport.getBoundingClientRect();
  const ax = typeof opts.anchorX === 'number' ? opts.anchorX - vr.left : dom.viewport.clientWidth / 2;
  const ay = typeof opts.anchorY === 'number' ? opts.anchorY - vr.top : dom.viewport.clientHeight / 2;
  const oL = dom.container.offsetLeft, oT = dom.container.offsetTop;
  const oW = Math.max(1, dom.container.offsetWidth), oH = Math.max(1, dom.container.offsetHeight);
  const relX = (dom.viewport.scrollLeft + ax - oL) / oW;
  const relY = (dom.viewport.scrollTop + ay - oT) / oH;

  doc.view.zoom = z;
  resizeCards();
  if (opts.center) {
    centerContainerInViewport(doc.view.sheet ? 'center' : 'page');
  } else {
    dom.viewport.scrollLeft = Math.max(0, dom.container.offsetLeft + relX * dom.container.offsetWidth - ax);
    dom.viewport.scrollTop = Math.max(0, dom.container.offsetTop + relY * dom.container.offsetHeight - ay);
  }
  zoomBusyUntil = performance.now() + (opts.settle ?? 160);
  scheduleRender();
  if (opts.recordHistory !== false) pushHistory();
  if (!opts.quiet) toast(`${Math.round(z * 100)}%`, { duration: 900 });
  emit('zoom-changed');
}

export function toggleFitView() {
  const doc = S.doc;
  if (!doc) return;
  const fit = computeFitZoom();
  if (doc.view.fitMemory && Math.abs(doc.view.zoom - fit) < 0.03) {
    const prev = doc.view.fitMemory;
    doc.view.fitMemory = null;
    setZoom(prev.zoom, { recordHistory: false, quiet: true, settle: 0 });
    dom.viewport.scrollLeft = prev.scrollLeft;
    dom.viewport.scrollTop = prev.scrollTop;
    pushHistory();
    toast(`Back to ${Math.round(doc.view.zoom * 100)}%`);
  } else {
    doc.view.fitMemory = { zoom: doc.view.zoom, scrollLeft: dom.viewport.scrollLeft, scrollTop: dom.viewport.scrollTop };
    if (Math.abs(doc.view.zoom - fit) >= 0.002) setZoom(fit, { keepFitMemory: true, recordHistory: false, quiet: true, settle: 0 });
    centerContainerInViewport(doc.view.sheet ? 'center' : 'page');
    pushHistory();
    toast(`Fit · ${Math.round(doc.view.zoom * 100)}%`);
  }
}

export function fitAndCenter() {
  const doc = S.doc;
  if (!doc) return;
  const fit = computeFitZoom();
  if (Math.abs(doc.view.zoom - fit) >= 0.002) {
    doc.view.fitMemory = { zoom: doc.view.zoom, scrollLeft: dom.viewport.scrollLeft, scrollTop: dom.viewport.scrollTop };
    setZoom(fit, { keepFitMemory: true, recordHistory: false, quiet: true, settle: 0 });
  }
  centerContainerInViewport(doc.view.sheet ? 'center' : 'page');
  pushHistory();
  toast(`Fit · ${Math.round(doc.view.zoom * 100)}%`);
}

// =====================================================================
// Navigation, page tracking and the page pill
// =====================================================================
export function goToPage(n, opts = {}) {
  const doc = S.doc;
  if (!doc) return;
  const target = clamp(Math.round(n), 1, doc.numPages);
  const prev = doc.view.page;
  doc.view.page = target;
  if (doc.view.sheet) {
    doc.view.sheetStep = pageToStep(doc, target);
    doc.view.page = stepToPage(doc, doc.view.sheetStep);
    buildLayout();
    centerContainerInViewport('center');
  } else if (layoutOf(doc) === 'row') {
    const card = getCard(target);
    if (card) {
      const left = dom.container.offsetLeft + card.offsetLeft - (dom.viewport.clientWidth - card.offsetWidth) / 2;
      dom.viewport.scrollTo({ left: Math.max(0, left), behavior: opts.instant || Math.abs(target - prev) > 3 ? 'auto' : 'smooth' });
    }
  } else {
    const card = getCard(target);
    if (card) {
      const top = dom.container.offsetTop + card.offsetTop - 44;
      const far = Math.abs(target - prev) > 3;
      dom.viewport.scrollTo({ top: Math.max(0, top), behavior: opts.instant || far ? 'auto' : 'smooth' });
    }
  }
  if (target !== prev || opts.forcePill) {
    pageChanged(doc, opts.forcePill || Math.abs(target - prev) > 1, opts.quiet);
  }
}

function pageChanged(doc, showPill, quiet) {
  if (doc.numPages >= REMEMBER_PAGE_MIN_PAGES && doc.notes) {
    if (doc.notes.lastPage !== doc.view.page) {
      doc.notes.lastPage = doc.view.page;
      markNotesChanged(doc);
    }
  }
  emit('page-changed');
  if (!quiet) registerPageTransition(doc.view.page, showPill);
}

let lastScroll = { t: 0, top: 0 };

function trackCurrentPage() {
  const doc = S.doc;
  if (!doc || doc.view.sheet) return;
  const now = performance.now();
  const speed = Math.abs(dom.viewport.scrollTop - lastScroll.top) / Math.max(1, now - lastScroll.t);
  lastScroll = { t: now, top: dom.viewport.scrollTop };
  const cards = dom.container.children;
  if (!cards.length) return;
  const row = layoutOf(doc) === 'row';
  const center = row ? dom.viewport.scrollLeft + dom.viewport.clientWidth * 0.5 : dom.viewport.scrollTop + dom.viewport.clientHeight * 0.45;
  const cStart = row ? dom.container.offsetLeft : dom.container.offsetTop;
  let lo = 0, hi = cards.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const c = cards[mid];
    if (row ? cStart + c.offsetLeft + c.offsetWidth < center : cStart + c.offsetTop + c.offsetHeight < center) lo = mid + 1;
    else hi = mid;
  }
  const page = Number(cards[lo].dataset.page);
  if (page !== doc.view.page) {
    doc.view.page = page;
    pageChanged(doc, speed > 1.1, false);
  }
}

const jumpHistory = [];
function registerPageTransition(page, force) {
  const now = performance.now();
  jumpHistory.push({ t: now, page });
  while (jumpHistory.length && now - jumpHistory[0].t > 1500) jumpHistory.shift();
  let multi = false;
  if (jumpHistory.length >= 2) {
    const ps = jumpHistory.map((h) => h.page);
    multi = Math.max(...ps) - Math.min(...ps) >= 2 || jumpHistory.length >= 3;
  }
  if (force || multi) showPagePill();
}

export function pageLabel() {
  const doc = S.doc;
  if (!doc) return '— / —';
  if (doc.view.sheet) {
    const f = framePages(doc, doc.view.sheetStep);
    if (f.half) return `${f.pages[0]}½ · ${f.pages[1]} / ${doc.numPages}`;
    const [l, r] = f.pages;
    return r && r !== l ? `${l} · ${r} / ${doc.numPages}` : `${l} / ${doc.numPages}`;
  }
  return `${doc.view.page} / ${doc.numPages}`;
}

let pillTimer = null;
let pillPinned = false;
export function showPagePill(ms = 3000) {
  if (!S.doc || !dom.pageInputWrap.classList.contains('hidden')) return;
  dom.pagePill.textContent = pageLabel();
  dom.pagePill.classList.add('visible');
  clearTimeout(pillTimer);
  pillTimer = setTimeout(() => { if (!pillPinned) dom.pagePill.classList.remove('visible'); }, ms);
}
export function pinPagePill(pinned) {
  pillPinned = pinned;
  if (pinned) showPagePill();
  else if (!pillTimer) dom.pagePill.classList.remove('visible');
  else { clearTimeout(pillTimer); pillTimer = setTimeout(() => dom.pagePill.classList.remove('visible'), 900); }
}
export function hidePagePill() {
  clearTimeout(pillTimer); pillTimer = null;
  dom.pagePill.classList.remove('visible');
}
on('page-changed', () => { dom.pagePill.textContent = pageLabel(); });

export function openPageInput() {
  const doc = S.doc;
  if (!doc) return;
  hidePagePill();
  dom.pageInputWrap.classList.remove('hidden');
  dom.pageInput.value = '';
  dom.pageInput.placeholder = String(doc.view.page);
  dom.pageInputTotal.textContent = `/ ${doc.numPages}`;
  dom.pageInput.focus();
}
function closePageInput() {
  dom.pageInputWrap.classList.add('hidden');
}
dom.pagePill.addEventListener('click', openPageInput);
dom.pageInput.addEventListener('input', () => {
  const clean = dom.pageInput.value.replace(/\D+/g, '').slice(0, 6);
  if (clean !== dom.pageInput.value) dom.pageInput.value = clean;
});
dom.pageInput.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') {
    e.preventDefault();
    const v = parseInt(dom.pageInput.value, 10);
    closePageInput();
    if (Number.isFinite(v) && S.doc) {
      pushHistory();
      goToPage(v, { instant: true, forcePill: true });
      pushHistory();
    }
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closePageInput();
  }
});
dom.pageInput.addEventListener('blur', () => setTimeout(closePageInput, 120));

export function stepPage(delta) {
  const doc = S.doc;
  if (!doc) return;
  if (doc.view.sheet) {
    const max = maxStep(doc);
    const next = clamp(doc.view.sheetStep + delta, 0, max);
    if (next === doc.view.sheetStep) return;
    doc.view.lastTurnedSlot = layoutOf(doc) === 'double' ? (delta > 0 ? (next % 2 === 1 ? 0 : 1) : (doc.view.sheetStep % 2 === 1 ? 0 : 1)) : -1;
    doc.view.sheetStep = next;
    doc.view.page = stepToPage(doc, next);
    buildLayout();
    centerContainerInViewport('center');
    pushHistory();
    pageChanged(doc, false, false);
    return;
  }
  const target = clamp(doc.view.page + delta, 1, doc.numPages);
  if (target === doc.view.page) return;
  goToPage(target, { instant: true });
  pushHistory();
}

export function scrollBy(dy) {
  dom.viewport.scrollBy({ top: dy, behavior: 'smooth' });
}

// ---------- views ----------
// Column and Left to right scroll through every page. The paged views show one frame
// at a time and turn with the arrow keys / Page Up-Down:
//   One page:      1, 2, 3 …
//   Book:          1+2, 3+4, 5+6 …
//   Double sheet:  1+2, 3+2, 3+4, 5+4, 5+6 … (each turn replaces the page you finished)
//   Single sheet:  1, top of 2 over bottom of 1, 2, top of 3 over bottom of 2, 3 …
export const VIEWS = {
  column: 'Column', row: 'Left to right', single: 'One page', book: 'Book (two pages)', double: 'Double sheet', half: 'Single sheet',
};
const PAGED = new Set(['single', 'book', 'double', 'half']);
export const layoutOf = (doc) => doc?.view.layout || 'column';

export function sheetSpreadPages(doc, step) {
  if (doc.numPages <= 1) return [1, null];
  const s = clamp(step, 0, Math.max(0, doc.numPages - 2));
  const left = Math.min(doc.numPages, 1 + 2 * Math.floor((s + 1) / 2));
  const right = Math.min(doc.numPages, 2 + 2 * Math.floor(s / 2));
  return [left, right];
}
function maxStep(doc) {
  const n = doc.numPages;
  switch (layoutOf(doc)) {
    case 'single': return n - 1;
    case 'book': return Math.ceil(n / 2) - 1;
    case 'double': return Math.max(0, n - 2);
    case 'half': return 2 * (n - 1);
    default: return 0;
  }
}
// What a paged view shows at `step`. For the Single sheet half-turn frames, pages are
// [the page whose bottom half shows, the page whose top half shows].
export function framePages(doc, step) {
  const n = doc.numPages;
  const s = clamp(step, 0, maxStep(doc));
  switch (layoutOf(doc)) {
    case 'single': return { pages: [s + 1], half: false };
    case 'book': return { pages: [2 * s + 1, 2 * s + 2].filter((p) => p <= n), half: false };
    case 'half': return s % 2 === 0 ? { pages: [s / 2 + 1], half: false } : { pages: [(s + 1) / 2, (s + 1) / 2 + 1], half: true };
    default: {
      const [l, r] = sheetSpreadPages(doc, s);
      return { pages: r && r !== l ? [l, r] : [l], half: false };
    }
  }
}
function pageToStep(doc, page) {
  switch (layoutOf(doc)) {
    case 'single': return clamp(page - 1, 0, maxStep(doc));
    case 'book': return clamp(Math.floor((page - 1) / 2), 0, maxStep(doc));
    case 'half': return clamp(2 * (page - 1), 0, maxStep(doc));
    default: return doc.numPages <= 2 || page <= 2 ? 0 : clamp(page - 2, 0, maxStep(doc));
  }
}
// The page you are on for a step (the newest page in view; the lower page of a half turn).
function stepToPage(doc, step) {
  const f = framePages(doc, step);
  if (f.half) return f.pages[0];
  return Math.max(...f.pages);
}

export function setView(layout) {
  const doc = S.doc;
  if (!doc || !VIEWS[layout]) return;
  if (layoutOf(doc) === layout) { emit('sheet-changed'); return; }
  closeLoupe();
  saveViewState(doc);
  const page = doc.view.sheet ? (framePages(doc, doc.view.sheetStep).pages[0]) : doc.view.page;
  doc.view.layout = layout;
  doc.view.sheet = PAGED.has(layout);
  if (doc.view.sheet) { doc.view.lastPaged = layout; doc.view.sheetStep = pageToStep(doc, page); doc.view.page = stepToPage(doc, doc.view.sheetStep); }
  else doc.view.page = page;
  doc.view.lastTurnedSlot = -1;
  doc.view.fitMemory = null;
  doc.view.zoom = computeFitZoom(doc);
  buildLayout();
  centerContainerInViewport(doc.view.sheet ? 'center' : 'page');
  pushHistory();
  emit('sheet-changed');
  emit('page-changed');
  toast(VIEWS[layout]);
}
// M (Sheet reader): between Column and the last paged view (Double sheet at first).
export function toggleSheetReader() {
  const doc = S.doc;
  if (!doc) return;
  setView(doc.view.sheet ? 'column' : (doc.view.lastPaged || 'double'));
}

// ---------- view history (undo/redo of zoom, pans and page jumps) ----------
function snapshot() {
  const d = S.doc;
  return { seq: ++S.histSeq, zoom: d.view.zoom, sl: dom.viewport.scrollLeft, st: dom.viewport.scrollTop, page: d.view.page, sheet: d.view.sheet, step: d.view.sheetStep, layout: layoutOf(d) };
}
export function pushHistory() {
  const d = S.doc;
  if (!d) return;
  d.history.push(snapshot());
  if (d.history.length > 40) d.history.shift();
  d.future = [];
}
function applySnapshot(s) {
  const d = S.doc;
  const relayout = s.sheet !== d.view.sheet || s.step !== d.view.sheetStep || (s.layout || 'column') !== layoutOf(d);
  const rezoom = Math.abs(s.zoom - d.view.zoom) > 0.002;
  d.view.zoom = s.zoom; d.view.page = s.page; d.view.sheet = s.sheet; d.view.sheetStep = s.step; d.view.layout = s.layout || 'column';
  if (relayout) buildLayout();
  else if (rezoom) resizeCards();
  dom.viewport.scrollLeft = s.sl;
  dom.viewport.scrollTop = s.st;
  scheduleRender();
  emit('page-changed');
  emit('sheet-changed');
}
// The seq of the newest view change that can be undone / the oldest that can be redone.
export const viewUndoSeq = () => (S.doc && S.doc.history.length > 1 ? S.doc.history[S.doc.history.length - 1].seq || 0 : -1);
export const viewRedoSeq = () => (S.doc && S.doc.future.length ? S.doc.future[S.doc.future.length - 1].seq || 0 : Infinity);
export function undoView() {
  const d = S.doc;
  if (!d) return;
  if (S.loupe) { closeLoupe(); return; }
  if (d.history.length <= 1) { toast('Nothing to undo'); return; }
  d.future.push(d.history.pop());
  applySnapshot(d.history[d.history.length - 1]);
  toast('Undo');
}
export function redoView() {
  const d = S.doc;
  if (!d || !d.future.length) return;
  const s = d.future.pop();
  d.history.push(s);
  applySnapshot(s);
  toast('Redo');
}

// =====================================================================
// Find
// =====================================================================
const find = { matches: [], index: -1, query: '', loading: false, pending: null };

async function ensureAllText(doc) {
  for (let p = 1; p <= doc.numPages; p++) {
    if (doc.text[p - 1]) continue;
    try {
      const page = await doc.pdf.getPage(p);
      doc.text[p - 1] = await page.getTextContent();
    } catch (_) {
      doc.text[p - 1] = { items: [] };
    }
    if (p % 25 === 0) dom.findCount.textContent = `${Math.round((p / doc.numPages) * 100)}%`;
  }
}

function textItems(doc, p) {
  const tc = doc.text[p - 1];
  return tc ? tc.items.filter((it) => it.str !== undefined) : [];
}

let searchSeq = 0;
export async function runSearch(query, jump = true) {
  const doc = S.doc;
  const seq = ++searchSeq;
  find.query = query;
  find.matches = [];
  find.index = -1;
  clearAllHighlights();
  if (!doc || !query) { dom.findCount.textContent = '0 / 0'; return; }
  dom.findCount.textContent = '…';
  await ensureAllText(doc);
  if (seq !== searchSeq || S.doc !== doc) return;
  const q = query.toLocaleLowerCase();
  for (let p = 1; p <= doc.numPages; p++) {
    textItems(doc, p).forEach((it, k) => {
      const s = it.str.toLocaleLowerCase();
      let i = s.indexOf(q);
      while (i !== -1) {
        find.matches.push({ page: p, k, start: i, len: q.length });
        i = s.indexOf(q, i + Math.max(1, q.length));
      }
    });
  }
  find.matches.forEach((m, i) => { m.i = i; });
  if (!find.matches.length) { dom.findCount.textContent = '0 / 0'; return; }
  if (jump) {
    const from = doc.view.page;
    const first = find.matches.findIndex((m) => m.page >= from);
    focusMatch(first === -1 ? 0 : first);
  } else {
    dom.findCount.textContent = `0 / ${find.matches.length}`;
    for (const c of dom.container.children) if (c._zoom != null) applyHighlights(c);
  }
}

function clearHighlights(card) {
  const tl = card._textLayer;
  if (!tl || !card._marked) return;
  const divs = tl.textDivs, strs = tl.textContentItemsStr;
  for (const k of card._marked) if (divs[k]) divs[k].textContent = strs[k];
  card._marked = null;
}
function clearAllHighlights() {
  for (const c of dom.container.children) clearHighlights(c);
}

function applyHighlights(card) {
  clearHighlights(card);
  const tl = card._textLayer;
  if (!tl || !find.matches.length || !S.findOpen) return;
  const page = Number(card.dataset.page);
  const mine = find.matches.filter((m) => m.page === page);
  if (!mine.length) return;
  const byK = new Map();
  for (const m of mine) {
    if (!byK.has(m.k)) byK.set(m.k, []);
    byK.get(m.k).push(m);
  }
  const divs = tl.textDivs, strs = tl.textContentItemsStr;
  card._marked = [];
  for (const [k, list] of byK) {
    const div = divs[k];
    const str = strs[k];
    if (!div || str == null) continue;
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const m of list) {
      if (m.start < last) continue;
      if (m.start > last) frag.append(str.slice(last, m.start));
      const mark = document.createElement('mark');
      mark.textContent = str.slice(m.start, m.start + m.len);
      mark.dataset.mi = String(m.i);
      if (m.i === find.index) mark.classList.add('active');
      frag.append(mark);
      last = m.start + m.len;
    }
    if (last < str.length) frag.append(str.slice(last));
    div.textContent = '';
    div.append(frag);
    card._marked.push(k);
  }
}

function focusMatch(i) {
  const doc = S.doc;
  if (!doc || !find.matches.length) return;
  const n = find.matches.length;
  find.index = ((i % n) + n) % n;
  const m = find.matches[find.index];
  dom.findCount.textContent = `${find.index + 1} / ${n}`;
  find.pending = m;
  if (doc.view.sheet && !framePages(doc, doc.view.sheetStep).pages.includes(m.page)) goToPage(m.page, { quiet: true });
  const card = getCard(m.page);
  if (!card) return;
  for (const c of dom.container.children) {
    c.querySelectorAll('mark.active').forEach((x) => x.classList.remove('active'));
  }
  if (card._zoom === doc.view.zoom && card._textLayer) {
    revealPendingMatch(card);
  } else if (!doc.view.sheet) {
    const top = dom.container.offsetTop + card.offsetTop - 44;
    dom.viewport.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
  }
}

function revealPendingMatch(card) {
  const m = find.pending;
  if (!m || Number(card.dataset.page) !== m.page) return;
  find.pending = null;
  applyHighlights(card);
  const mark = card.querySelector(`mark[data-mi="${m.i}"]`);
  if (!mark) return;
  mark.classList.add('active');
  const vr = dom.viewport.getBoundingClientRect();
  const hr = mark.getBoundingClientRect();
  dom.viewport.scrollTo({
    top: Math.max(0, dom.viewport.scrollTop + (hr.top - vr.top) - dom.viewport.clientHeight * 0.42),
    left: Math.max(0, dom.viewport.scrollLeft + (hr.left - vr.left) - dom.viewport.clientWidth * 0.42),
    behavior: 'smooth',
  });
}
on('card-rendered', (card) => { if (find.pending && card._doc === S.doc) revealPendingMatch(card); });

export function openFind() {
  if (!S.doc) return;
  S.findOpen = true;
  dom.findBar.classList.remove('hidden');
  $('btn-find').setAttribute('aria-pressed', 'true');
  emit('hud-refresh');
  dom.findInput.focus();
  dom.findInput.select();
  if (dom.findInput.value.trim()) runSearch(dom.findInput.value.trim(), false);
}
export function closeFind() {
  S.findOpen = false;
  dom.findBar.classList.add('hidden');
  $('btn-find').setAttribute('aria-pressed', 'false');
  find.matches = []; find.index = -1; find.pending = null;
  clearAllHighlights();
  dom.findInput.blur();
  emit('hud-refresh');
}
export function toggleFind() { S.findOpen ? closeFind() : openFind(); }

const debouncedSearch = debounce(() => runSearch(dom.findInput.value.trim(), true), 160);
dom.findInput.addEventListener('input', debouncedSearch);
dom.findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    debouncedSearch.flush();
    if (find.matches.length) focusMatch(find.index + (e.shiftKey ? -1 : 1));
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeFind();
  }
});
$('find-next').addEventListener('click', () => focusMatch(find.index + 1));
$('find-prev').addEventListener('click', () => focusMatch(find.index - 1));
$('find-close').addEventListener('click', closeFind);

// =====================================================================
// Shift+drag zoom loupe and Ctrl+C magnifier copy
// =====================================================================
S.loupe = null;

function createSelectionBox() {
  const box = document.createElement('div');
  box.className = 'loupe-selection-box';
  return box;
}

export function closeLoupe() {
  if (S.loupe?.boxEl) S.loupe.boxEl.remove();
  S.loupe = null;
  dom.zoomPopover.style.display = 'none';
}

async function renderPageRegion(ctx, pageNum, scale, cropX, cropY) {
  const page = await S.doc.pdf.getPage(pageNum);
  const vp = viewportFor(S.doc, pageNum, page, scale);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, -cropX * scale, -cropY * scale] }).promise;
}

async function renderLoupe() {
  const lp = S.loupe;
  if (!lp || !S.doc) return;
  const d = dimsOf(S.doc, lp.pageNum);
  const cw = Math.max(12, lp.nw * d.w), ch = Math.max(12, lp.nh * d.h);
  const cx = lp.nx * d.w, cy = lp.ny * d.h;
  const aspect = cw / ch;
  const maxW = Math.min(innerWidth - 36, Math.max(360, innerWidth * 0.84));
  const maxH = Math.min(innerHeight - 48, Math.max(220, innerHeight * 0.62));
  let w = Math.max(220, cw * S.doc.view.zoom * lp.mag);
  let h = w / aspect;
  if (w > maxW) { w = maxW; h = w / aspect; }
  if (h > maxH) { h = maxH; w = h * aspect; }
  lp.w = Math.round(w); lp.h = Math.round(h);
  lp.x = clamp(lp.x, 14, innerWidth - lp.w - 14);
  lp.y = clamp(lp.y, 14, innerHeight - lp.h - 14);
  Object.assign(dom.zoomPopover.style, { width: `${lp.w}px`, height: `${lp.h}px`, left: `${lp.x}px`, top: `${lp.y}px`, display: 'block' });
  dom.zoomPopoverMag.textContent = `${lp.mag.toFixed(1)}x`;
  const dpr = Math.min(devicePixelRatio || 1, 2.5);
  const canvas = dom.zoomPopoverCanvas;
  canvas.width = Math.max(1, Math.round(lp.w * dpr));
  canvas.height = Math.max(1, Math.round(lp.h * dpr));
  try { await renderPageRegion(canvas.getContext('2d'), lp.pageNum, (lp.w * dpr) / cw, cx, cy); applyLook(canvas); } catch (_) {}
}
on('appearance-changed', () => { if (S.loupe) renderLoupe(); });

function openLoupe(pageNum, card, nx, ny, nw, nh, boxEl) {
  if (S.loupe?.boxEl && S.loupe.boxEl !== boxEl) S.loupe.boxEl.remove();
  const r = card.getBoundingClientRect();
  const sl = r.left + nx * r.width, st = r.top + ny * r.height, sw = nw * r.width, sh = nh * r.height;
  const mag = 2.4;
  const ew = Math.min(innerWidth * 0.84, Math.max(260, sw * mag));
  const eh = ew / Math.max(0.25, sw / sh);
  let x = sl + sw / 2 - ew / 2;
  let y = st + sh + 16;
  if (y + Math.min(eh, innerHeight * 0.62) > innerHeight - 16) y = Math.max(16, st - Math.min(eh, innerHeight * 0.62) - 16);
  S.loupe = { pageNum, nx, ny, nw, nh, mag, boxEl, x, y, w: ew, h: eh };
  renderLoupe();
}

function reanchorLoupeBox() {
  const lp = S.loupe;
  if (!lp) return;
  const card = getCard(lp.pageNum);
  if (!card) { lp.boxEl?.remove(); return; }
  if (!lp.boxEl) lp.boxEl = createSelectionBox();
  if (lp.boxEl.parentElement !== card) card.append(lp.boxEl);
  Object.assign(lp.boxEl.style, { left: `${lp.nx * 100}%`, top: `${lp.ny * 100}%`, width: `${lp.nw * 100}%`, height: `${lp.nh * 100}%` });
}
on('cards-built', reanchorLoupeBox);

$('zoom-popover-close').addEventListener('click', (e) => { e.stopPropagation(); closeLoupe(); });
let popDrag = null;
dom.zoomPopover.addEventListener('mousedown', (e) => {
  if (e.target.closest('#zoom-popover-close') || e.button !== 0 || !S.loupe) return;
  e.stopPropagation();
  popDrag = { dx: e.clientX - S.loupe.x, dy: e.clientY - S.loupe.y };
  dom.zoomPopover.classList.add('is-dragging');
});
dom.zoomPopover.addEventListener('wheel', (e) => {
  if (!S.loupe) return;
  e.preventDefault();
  e.stopPropagation();
  S.loupe.mag = clamp(Math.round(S.loupe.mag * (e.deltaY < 0 ? 1.12 : 1 / 1.12) * 10) / 10, 1.2, 6);
  renderLoupe();
}, { passive: false });

export function enterCopyCaptureMode() {
  if (!S.doc) return;
  emit('laser-off');
  S.copyCaptureMode = true;
  document.body.classList.add('copy-capture-active');
  toast('Drag over a region to copy it · Esc cancels', { duration: 2800 });
  if (S.pointerInWindow) updateLens(S.laserX, S.laserY);
}
export function exitCopyCaptureMode(silent = false) {
  if (!S.copyCaptureMode) return;
  S.copyCaptureMode = false;
  document.body.classList.remove('copy-capture-active');
  dom.lens.classList.remove('visible');
  if (!silent) toast('Copy cancelled', { duration: 1200 });
}

function updateLens(x, y) {
  if (!S.copyCaptureMode || selecting) { dom.lens.classList.remove('visible'); return; }
  const card = document.elementFromPoint(x, y)?.closest('.page-card');
  const src = card?.querySelector('.pdf-canvas');
  if (!card || !src || !src.width) { dom.lens.classList.remove('visible'); return; }
  const r = card.getBoundingClientRect();
  const relX = (x - r.left) / Math.max(1, r.width), relY = (y - r.top) / Math.max(1, r.height);
  const size = 104, dpr = Math.min(devicePixelRatio || 1, 2), zf = 2.2;
  if (dom.lensCanvas.width !== Math.round(size * dpr)) {
    dom.lensCanvas.width = Math.round(size * dpr);
    dom.lensCanvas.height = Math.round(size * dpr);
  }
  const ctx = dom.lensCanvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, dom.lensCanvas.width, dom.lensCanvas.height);
  const sw = (size / zf) * (src.width / Math.max(1, r.width)), sh = (size / zf) * (src.height / Math.max(1, r.height));
  ctx.drawImage(src, relX * src.width - sw / 2, relY * src.height - sh / 2, sw, sh, 0, 0, dom.lensCanvas.width, dom.lensCanvas.height);
  dom.lens.style.left = `${Math.round(x)}px`;
  dom.lens.style.top = `${Math.round(y)}px`;
  dom.lens.classList.add('visible');
}

function textInRegion(card, nx, ny, nw, nh) {
  const r = card.getBoundingClientRect();
  const L = r.left + nx * r.width, T = r.top + ny * r.height, R = L + nw * r.width, B = T + nh * r.height;
  const hits = [];
  card.querySelectorAll('.textLayer span:not(.markedContent)').forEach((s) => {
    const q = s.getBoundingClientRect();
    if (Math.min(q.right, R) - Math.max(q.left, L) > 2 && Math.min(q.bottom, B) - Math.max(q.top, T) > 2) {
      const t = s.textContent.trim();
      if (t) hits.push({ top: q.top, left: q.left, t });
    }
  });
  hits.sort((a, b) => (Math.abs(a.top - b.top) > 8 ? a.top - b.top : a.left - b.left));
  return hits.map((h) => h.t).join(' ');
}

async function copyRegion(pageNum, card, nx, ny, nw, nh) {
  const flash = document.createElement('div');
  flash.className = 'copy-shutter-flash';
  Object.assign(flash.style, { left: `${nx * 100}%`, top: `${ny * 100}%`, width: `${nw * 100}%`, height: `${nh * 100}%` });
  card.append(flash);
  setTimeout(() => flash.remove(), 420);
  const d = dimsOf(S.doc, pageNum);
  const cw = Math.max(12, nw * d.w), ch = Math.max(12, nh * d.h);
  const scale = 2.5;
  const out = document.createElement('canvas');
  out.width = Math.round(cw * scale);
  out.height = Math.round(ch * scale);
  const ctx = out.getContext('2d');
  try { await renderPageRegion(ctx, pageNum, scale, nx * d.w, ny * d.h); } catch (_) {}
  const notes = S.doc.notes.scribbles?.[pageNum];
  if (notes?.length && !S.scribblesHidden) {
    ctx.save();
    ctx.translate(-nx * d.w * scale, -ny * d.h * scale);
    drawStrokes(ctx, notes, d.w * scale, d.h * scale);
    ctx.restore();
  }
  try {
    const blob = await new Promise((res) => out.toBlob(res, 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    toast('Copied the region as an image');
    return;
  } catch (_) {}
  const text = textInRegion(card, nx, ny, nw, nh);
  if (text) {
    try { await navigator.clipboard.writeText(text); toast('Copied the text in that region'); return; } catch (_) {}
  }
  toast('Could not copy to the clipboard');
}

// =====================================================================
// Pointer: pan (left or middle button), Shift+drag loupe, copy capture
// =====================================================================
let pan = null;
let selecting = null;

dom.workspace.addEventListener('mousedown', (e) => {
  if (!e.target.closest('.vp')) return;
  if (!S.doc) return;
  if (e.button === 1) { e.preventDefault(); startAutoscroll(e); return; }
  if (e.button !== 0) return;
  if (e.target.closest('.audio-stamp, #zoom-popover, #empty-state')) return;
  if (S.scribbling && e.button === 0) return; // scribble layer handles it

  if (e.button === 0 && (e.shiftKey || S.copyCaptureMode)) {
    const card = e.target.closest('.page-card');
    if (!card) { if (S.copyCaptureMode) exitCopyCaptureMode(); return; }
    e.preventDefault();
    dom.lens.classList.remove('visible');
    const r = card.getBoundingClientRect();
    const sx = clamp(e.clientX - r.left, 0, r.width), sy = clamp(e.clientY - r.top, 0, r.height);
    const box = createSelectionBox();
    Object.assign(box.style, { left: `${sx}px`, top: `${sy}px`, width: '0px', height: '0px' });
    card.append(box);
    selecting = { card, page: Number(card.dataset.page), sx, sy, cx: sx, cy: sy, box };
    dom.viewport.classList.add('is-zoom-selecting');
    return;
  }

  // Pressing on a word selects text (native selection); pressing on empty paper or desk pans.
  const onText = !!e.target.closest('.textLayer span:not(.markedContent):not([role="img"])');
  pan = { x: e.clientX, y: e.clientY, sl: dom.viewport.scrollLeft, st: dom.viewport.scrollTop, moved: false, button: e.button, text: onText };
});

window.addEventListener('mousemove', (e) => {
  if (popDrag && S.loupe) {
    S.loupe.x = clamp(e.clientX - popDrag.dx, 12, innerWidth - S.loupe.w - 12);
    S.loupe.y = clamp(e.clientY - popDrag.dy, 12, innerHeight - S.loupe.h - 12);
    dom.zoomPopover.style.left = `${Math.round(S.loupe.x)}px`;
    dom.zoomPopover.style.top = `${Math.round(S.loupe.y)}px`;
    return;
  }
  if (selecting) {
    const r = selecting.card.getBoundingClientRect();
    selecting.cx = clamp(e.clientX - r.left, 0, r.width);
    selecting.cy = clamp(e.clientY - r.top, 0, r.height);
    Object.assign(selecting.box.style, {
      left: `${Math.min(selecting.sx, selecting.cx)}px`, top: `${Math.min(selecting.sy, selecting.cy)}px`,
      width: `${Math.abs(selecting.cx - selecting.sx)}px`, height: `${Math.abs(selecting.cy - selecting.sy)}px`,
    });
    return;
  }
  if (S.copyCaptureMode) { updateLens(e.clientX, e.clientY); return; }
  if (pan && !pan.text) {
    const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
    if (!pan.moved && Math.hypot(dx, dy) > 4) {
      pan.moved = true;
      dom.viewport.classList.add('is-panning');
      document.body.classList.add('viewport-panning');
      window.getSelection()?.removeAllRanges();
    }
    if (pan.moved) {
      dom.viewport.scrollLeft = pan.sl - dx;
      dom.viewport.scrollTop = pan.st - dy;
    }
  }
});

window.addEventListener('mouseup', (e) => {
  if (popDrag) { popDrag = null; dom.zoomPopover.classList.remove('is-dragging'); return; }
  if (selecting) {
    const s = selecting;
    selecting = null;
    dom.viewport.classList.remove('is-zoom-selecting');
    const x = Math.min(s.sx, s.cx), y = Math.min(s.sy, s.cy), w = Math.abs(s.cx - s.sx), h = Math.abs(s.cy - s.sy);
    const cw = s.card.clientWidth, ch = s.card.clientHeight;
    if (S.copyCaptureMode) {
      s.box.remove();
      exitCopyCaptureMode(true);
      if (w >= 12 && h >= 12) copyRegion(s.page, s.card, x / cw, y / ch, w / cw, h / ch);
      return;
    }
    if (w >= 18 && h >= 18) openLoupe(s.page, s.card, x / cw, y / ch, w / cw, h / ch, s.box);
    else s.box.remove();
    return;
  }
  if (pan) {
    const p = pan;
    pan = null;
    dom.viewport.classList.remove('is-panning');
    document.body.classList.remove('viewport-panning');
    if (p.moved) pushHistory();
    else if (p.text && !(window.getSelection()?.isCollapsed ?? true)) { /* a text selection, not a click */ }
    else if (p.button === 0 && !e.target.closest('a, .audio-stamp')) {
      if (S.loupe && !e.target.closest('#zoom-popover')) closeLoupe();
      emit('workspace-click', e.clientX, e.clientY);
    }
  }
});

// Ctrl+wheel and touchpad pinch zoom around the cursor; Shift+wheel scrolls sideways.
// A touchpad pinch arrives as Ctrl+wheel with small, fractional steps; a mouse wheel
// sends whole notches (about 100). Steps are added up and applied once per frame.
let wheelHistTimer = null;
let pinch = null; // { factor, x, y, raf }
function queueZoom(factor, x, y) {
  if (!pinch) pinch = { factor: 1, x, y, raf: 0 };
  pinch.factor *= factor; pinch.x = x; pinch.y = y;
  if (!pinch.raf) pinch.raf = requestAnimationFrame(() => {
    const p = pinch; pinch = null;
    if (S.doc) setZoom(S.doc.view.zoom * p.factor, { anchorX: p.x, anchorY: p.y, recordHistory: false, quiet: true, settle: 120 });
  });
  clearTimeout(wheelHistTimer);
  wheelHistTimer = setTimeout(() => { pushHistory(); if (S.doc) toast(`${Math.round(S.doc.view.zoom * 100)}%`, { duration: 900 }); }, 280);
}
dom.workspace.addEventListener('wheel', (e) => {
  if (!S.doc) return;
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    const isPinch = e.deltaMode === 0 && (!Number.isInteger(dy) || Math.abs(dy) < 50);
    queueZoom(Math.exp(-dy * (isPinch ? 0.01 : 0.0018)), e.clientX, e.clientY);
    return;
  }
  // Alt+wheel scrolls every pane together (by distance or by page, as chosen for Link scroll).
  if (e.altKey && panes.length > 1) {
    e.preventDefault();
    const k = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? cur.vp.clientHeight : 1;
    linkOnceUntil = performance.now() + 250;
    if (e.shiftKey) cur.vp.scrollLeft += (e.deltaY || e.deltaX) * k;
    else { cur.vp.scrollTop += e.deltaY * k; cur.vp.scrollLeft += e.deltaX * k; }
    return;
  }
  if (e.shiftKey) {
    e.preventDefault();
    dom.viewport.scrollLeft += Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
  }
}, { passive: false });

// Two-finger pinch on a touch screen.
let touchPinch = null;
const touchDist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
dom.workspace.addEventListener('touchstart', (e) => {
  if (!S.doc || e.touches.length !== 2) return;
  touchPinch = { d: touchDist(e.touches), z: S.doc.view.zoom };
}, { passive: true });
dom.workspace.addEventListener('touchmove', (e) => {
  if (!touchPinch || e.touches.length !== 2 || !S.doc) return;
  e.preventDefault();
  const x = (e.touches[0].clientX + e.touches[1].clientX) / 2, y = (e.touches[0].clientY + e.touches[1].clientY) / 2;
  const target = touchPinch.z * touchDist(e.touches) / touchPinch.d;
  queueZoom(target / (S.doc.view.zoom * (pinch ? pinch.factor : 1)), x, y);
}, { passive: false });
dom.workspace.addEventListener('touchend', (e) => { if (e.touches.length < 2) touchPinch = null; });

window.addEventListener('resize', () => {
  muteLink(400);
  syncViewportSizeVars();
  for (const p of panes) withPane(p, restoreAnchor);
  reanchorLoupeBox();
  scheduleRender();
});

// =====================================================================
// Print: renders every page at print resolution, scribbles included
// =====================================================================
export async function printDoc() {
  const doc = S.doc;
  if (!doc) return;
  toast('Preparing pages for printing…', { duration: 60000 });
  dom.printRoot.replaceChildren();
  const urls = [];
  const scale = 200 / 72;
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.pdf.getPage(p);
      const vp = viewportFor(doc, p, page, scale);
      const c = document.createElement('canvas');
      c.width = Math.ceil(vp.width);
      c.height = Math.ceil(vp.height);
      const ctx = c.getContext('2d', { alpha: false });
      await page.render({ canvasContext: ctx, viewport: vp, intent: 'print', background: '#ffffff' }).promise;
      const strokes = doc.notes.scribbles?.[p];
      if (strokes?.length && !S.scribblesHidden) drawStrokes(ctx, strokes, c.width, c.height);
      const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.92));
      c.width = 0; c.height = 0;
      const url = URL.createObjectURL(blob);
      urls.push(url);
      const img = new Image();
      img.src = url;
      img.alt = '';
      dom.printRoot.append(img);
      if (p % 5 === 0) toast(`Preparing pages for printing… ${p} / ${doc.numPages}`, { duration: 60000 });
    }
    await Promise.all([...dom.printRoot.querySelectorAll('img')].map((im) => im.decode().catch(() => {})));
    $('toast').classList.remove('visible');
    window.print();
  } catch (err) {
    console.error(err);
    toast('Could not prepare the document for printing');
  } finally {
    setTimeout(() => { dom.printRoot.replaceChildren(); urls.forEach((u) => URL.revokeObjectURL(u)); }, 1000);
  }
}


// =====================================================================
// Workspace grid. "Follow": the grid moves and scales with the pages and lines up with
// an A4 sheet (10 x 14 squares of about 21 mm, quartered); pages are spaced one small
// square apart so every page edge lands on a line. "Still": a fixed grid that does not
// move or zoom.
// =====================================================================
const A4 = { w: 595.28, h: 841.89 }; // points, = pdf.js size at zoom 1
const isA4 = (d) => d && Math.abs(d.w - A4.w) < 3 && Math.abs(d.h - A4.h) < 3;
let deskRaf = 0;
export function syncDesk() {
  cancelAnimationFrame(deskRaf);
  deskRaf = requestAnimationFrame(() => {
    document.documentElement.dataset.desk = S.deskFollow ? 'follow' : 'still';
    for (const p of panes) deskFor(p);
  });
}
function deskFor(p) {
  const vp = p.vp;
  const follow = S.deskFollow && !!p.doc;
  vp.classList.toggle('desk-follow', follow);
  if (!follow) { p.container.style.removeProperty('--page-gap'); return; }
  const z = p.doc.view.zoom;
  const first = p.container.firstElementChild;
  const d0 = dimsOf(p.doc, Number(first?.dataset.page || 1));
  // A4 pages: use the drawn (rounded) page size so the lines sit exactly on the edges.
  const w = first && isA4(d0) ? first.offsetWidth : A4.w * z;
  const h = first && isA4(d0) ? first.offsetHeight : A4.h * z;
  const gx = w / 10, gy = h / 14;
  p.container.style.setProperty('--page-gap', `${gy / 4}px`);
  let ox = 0, oy = 0;
  if (first) {
    const vr = vp.getBoundingClientRect(), r = first.getBoundingClientRect();
    ox = r.left - vr.left + vp.scrollLeft - vp.clientLeft;
    oy = r.top - vr.top + vp.scrollTop - vp.clientTop;
  }
  const mod = (a, m) => ((a % m) + m) % m;
  vp.style.setProperty('--gx', `${gx}px`); vp.style.setProperty('--gy', `${gy}px`);
  vp.style.setProperty('--mx', `${gx / 4}px`); vp.style.setProperty('--my', `${gy / 4}px`);
  vp.style.setProperty('--ox', `${mod(ox, gx)}px`); vp.style.setProperty('--oy', `${mod(oy, gy)}px`);
}
export function setDeskFollow(on) {
  S.deskFollow = !!on;
  syncDesk();
  emit('settings-changed');
}
const deskRO = new ResizeObserver(syncDesk);
const deskMO = new MutationObserver(syncDesk);
function watchDesk(p) {
  deskRO.observe(p.container); deskRO.observe(p.vp);
  deskMO.observe(p.container, { childList: true, attributes: true, attributeFilter: ['class'] });
}
watchDesk(cur);
on('cards-resized', syncDesk);
on('zoom-changed', syncDesk);
syncDesk();


// =====================================================================
// Side by side: show, hide, move and focus panes
// =====================================================================
function syncPaneMarks() {
  document.body.classList.toggle('multi-pane', panes.length > 1);
  for (const p of panes) {
    p.el.classList.toggle('is-active', p === cur);
    p.el.querySelector('.pane-name').textContent = p.doc ? p.doc.name : '';
    p.el.querySelector('.pane-tag').title = p.doc ? p.doc.path : '';
  }
}

// Makes another pane the active one. The pages stay as they are: nothing is redrawn.
export function focusPane(p) {
  if (!p || p === cur || !panes.includes(p)) return;
  if (S.doc) { saveViewState(S.doc); flushNotes(S.doc); }
  closeLoupe();
  exitCopyCaptureMode(true);
  clearAllHighlights();
  cur = p; S.pane = p; S.doc = p.doc;
  find.matches = []; find.index = -1;
  syncPaneMarks();
  if (S.doc) backend.setTitle(`${S.doc.name} — NiSH PDF Viewer`).catch(() => {});
  emit('doc-activated', S.doc);
  emit('page-changed');
  if (S.findOpen && dom.findInput.value.trim()) runSearch(dom.findInput.value.trim(), false);
  scheduleRender();
}

function createPane() {
  const el = document.createElement('div');
  el.className = 'pane';
  el.innerHTML = '<main class="vp" tabindex="-1"><div class="pages-stage"><div class="pages-container"></div></div></main>';
  const p = newPane(el);
  watchDesk(p);
  return p;
}

function addPaneTag(p) {
  const tag = el2('div', 'pane-tag chrome-card');
  const grip = el2('span', 'handle');
  grip.title = 'Drag to move';
  grip.innerHTML = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01"/></svg>';
  const name = el2('span', 'pane-name');
  const hide = el2('button', 'btn');
  hide.type = 'button';
  hide.setAttribute('aria-label', 'Take out of view (stays in working memory)');
  hide.title = 'Take out of view';
  hide.innerHTML = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>';
  hide.addEventListener('click', (e) => { e.stopPropagation(); hidePane(p.doc); });
  tag.addEventListener('mousedown', (e) => e.stopPropagation());
  grip.addEventListener('pointerdown', (e) => { if (p.doc) startDocDrag(e, p.doc); });
  tag.append(grip, name, hide);
  p.el.append(tag);
}
function el2(tag, cls) { const n = document.createElement(tag); n.className = cls; return n; }

// Fits every file to its pane after panes were added or taken away.
function relayoutPanes(refit) {
  muteLink(500);
  syncPaneMarks();
  syncViewportSizeVars();
  if (refit) {
    for (const p of panes) {
      if (!p.doc) continue;
      withPane(p, () => {
        const fit = computeFitZoom();
        if (Math.abs(fit - p.doc.view.zoom) >= 0.002) setZoom(fit, { quiet: true, recordHistory: false, settle: 0 });
        centerContainerInViewport(p.doc.view.sheet ? 'center' : 'page');
      });
    }
  } else {
    for (const p of panes) withPane(p, restoreAnchor);
  }
  syncDesk();
  scheduleRender();
  emit('docs-changed');
}

// Shows an open file in a new pane at slot `at` (default: right of the active pane).
export function showBeside(doc, at = panes.indexOf(cur) + 1) {
  if (!doc) return false;
  const shown = panes.find((p) => p.doc === doc);
  if (shown) { movePane(shown, at); return true; }
  if (!cur.doc) { activateDoc(doc); return true; }
  if (panes.length >= MAX_PANES) { toast('Up to four files side by side'); return false; }
  at = clamp(at, 0, panes.length);
  for (const q of panes) withPane(q, captureAnchor);
  const p = createPane();
  dom.workspace.insertBefore(p.el, panes[at]?.el || dom.dropHint);
  panes.splice(at, 0, p);
  syncViewportSizeVars();
  if (S.doc) { saveViewState(S.doc); flushNotes(S.doc); }
  cur = p; S.pane = p; S.doc = null;
  activateDoc(doc);
  relayoutPanes(true);
  return true;
}

// Takes a file out of view; it stays open in working memory.
export function hidePane(doc) {
  const p = panes.find((q) => q.doc === doc);
  if (!p || panes.length < 2) return;
  if (p === cur) saveViewState(doc);
  else doc.view.anchor = p.anchor ? { ...p.anchor } : null;
  flushNotes(doc);
  dropPane(p);
}

function dropPane(p) {
  const i = panes.indexOf(p);
  if (i < 0 || panes.length < 2) return;
  p.gen++;
  p.io?.disconnect();
  p.near.clear();
  for (const c of p.container.children) c._task?.cancel();
  panes.splice(i, 1);
  if (dom.empty.parentElement && p.el.contains(dom.empty)) panes[0].stage.append(dom.empty);
  p.el.remove();
  if (p === cur) {
    cur = null;
    const next = panes[Math.min(i, panes.length - 1)];
    cur = next; S.pane = next; S.doc = next.doc;
    syncPaneMarks();
    emit('doc-activated', S.doc);
    emit('page-changed');
  }
  relayoutPanes(true);
}

// Moves a pane to slot `at` (0 = leftmost).
export function movePane(p, at) {
  const from = panes.indexOf(p);
  if (from < 0) return;
  at = clamp(at, 0, panes.length);
  if (at === from || at === from + 1) return;
  for (const q of panes) withPane(q, captureAnchor);
  panes.splice(from, 1);
  const to = at > from ? at - 1 : at;
  panes.splice(to, 0, p);
  dom.workspace.insertBefore(p.el, panes[to + 1]?.el || dom.dropHint);
  relayoutPanes(false);
}

// Puts a file into pane p in place of what it shows.
function replaceInPane(p, doc) {
  const shown = panes.find((q) => q.doc === doc);
  if (shown === p) { focusPane(p); return; }
  if (shown) { // swap the two panes
    const a = panes.indexOf(p), b = panes.indexOf(shown);
    movePane(shown, a + (b < a ? 1 : 0));
    movePane(p, b + (a < b ? 1 : 0));
    focusPane(shown);
    return;
  }
  focusPane(p);
  activateDoc(doc);
  relayoutPanes(true);
}

// The first click, scroll or touch in another pane makes it the active one, before
// anything else handles the event.
function focusFromEvent(e) {
  const p = e.target.closest?.('.pane')?._pane;
  if (p && p !== cur && p.doc) focusPane(p);
}
dom.workspace.addEventListener('pointerdown', focusFromEvent, true);
dom.workspace.addEventListener('wheel', focusFromEvent, { capture: true, passive: true });
dom.workspace.addEventListener('touchstart', focusFromEvent, { capture: true, passive: true });

// ---------- dragging a file onto the workspace ----------
// Drop on a pane's left or right third to show the file beside it, or in the middle
// to show it there instead.
export function dropTargetAt(x, y, doc) {
  const wr = dom.workspace.getBoundingClientRect();
  if (x < wr.left || x > wr.right || y < wr.top || y > wr.bottom) return null;
  const p = panes.find((q) => { const r = q.el.getBoundingClientRect(); return x >= r.left && x < r.right; }) || panes[panes.length - 1];
  const r = p.el.getBoundingClientRect();
  const shown = panes.find((q) => q.doc === doc);
  const canAdd = !!shown || panes.length < MAX_PANES;
  let side = 'center';
  if (p.doc && (x < r.left + r.width / 3)) side = 'left';
  else if (p.doc && (x > r.right - r.width / 3)) side = 'right';
  if (shown === p) side = 'self';
  return { pane: p, side, canAdd, rect: r, wr };
}
export function showDropHint(t) {
  const h = dom.dropHint;
  if (!t || t.side === 'self') { h.classList.add('hidden'); return; }
  const { rect: r, wr } = t;
  let left = r.left, width = r.width;
  if (t.side === 'left') width = r.width / 2;
  if (t.side === 'right') { left = r.left + r.width / 2; width = r.width / 2; }
  const full = t.side !== 'center' && !t.canAdd;
  h.classList.toggle('full', full);
  Object.assign(h.style, { left: `${left - wr.left + 6}px`, top: '6px', width: `${width - 12}px`, height: `${wr.height - 12}px` });
  $('drop-hint-label').textContent = full ? 'Up to four side by side' : t.side === 'center' ? (t.pane.doc ? 'Show here' : 'Show') : t.side === 'left' ? 'Show beside, on the left' : 'Show beside, on the right';
  h.classList.remove('hidden');
}
export function dropDoc(t, doc) {
  showDropHint(null);
  if (!t || t.side === 'self') return;
  const i = panes.indexOf(t.pane);
  if (t.side === 'center') replaceInPane(t.pane, doc);
  else if (t.canAdd) showBeside(doc, t.side === 'left' ? i : i + 1);
}
// Drag from a handle (a pane's tag); the sidebar uses dropTargetAt / dropDoc directly.
function startDocDrag(e, doc) {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  const h = e.currentTarget;
  h.setPointerCapture(e.pointerId);
  let moved = false, t = null;
  const sx = e.clientX, sy = e.clientY;
  const move = (ev) => {
    if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
    moved = true;
    document.body.classList.add('dragging-doc');
    t = dropTargetAt(ev.clientX, ev.clientY, doc);
    showDropHint(t);
  };
  const up = () => {
    h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up);
    document.body.classList.remove('dragging-doc');
    if (moved) dropDoc(t, doc); else showDropHint(null);
  };
  h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
}
syncPaneMarks();

// Moves the pane showing doc to slot `at` (used by the sidebar's workspace group).
export function moveDocPane(doc, at) {
  const p = panes.find((q) => q.doc === doc);
  if (p) movePane(p, at);
}


// ---------- linked scrolling ----------
// With Link scroll on (or for one Alt+wheel), scrolling a pane moves the others: by the
// same distance, or to the same page and the same spot on it. Zooming and re-fitting
// never drag the other panes along.
let linkOnceUntil = 0;
let linkMuteUntil = 0;
export function muteLink(ms = 300) { linkMuteUntil = performance.now() + ms; }
function linking() { return panes.length > 1 && (S.linkScroll || performance.now() < linkOnceUntil); }

function linkFrom(p) {
  const top = p.vp.scrollTop, left = p.vp.scrollLeft;
  const dy = top - p.last.top, dx = left - p.last.left;
  p.last = { top, left };
  if (p.syncTo) { // this scroll came from another pane
    const done = Math.abs(top - p.syncTo.top) < 2 && Math.abs(left - p.syncTo.left) < 2;
    p.syncTo = null;
    if (done) return;
  }
  if (!linking() || performance.now() < linkMuteUntil || now() < zoomBusyUntil) return;
  if (!dy && !dx) return;
  if (S.linkMode === 'pages') {
    const pos = pagePos(p);
    if (!pos) return;
    for (const q of panes) if (q !== p && q.doc) setPagePos(q, pos);
  } else {
    for (const q of panes) {
      if (q === p || !q.doc) continue;
      const t = clamp(q.vp.scrollTop + dy, 0, q.vp.scrollHeight - q.vp.clientHeight);
      const l = clamp(q.vp.scrollLeft + dx, 0, q.vp.scrollWidth - q.vp.clientWidth);
      if (t === q.vp.scrollTop && l === q.vp.scrollLeft) continue;
      q.syncTo = { top: t, left: l };
      q.vp.scrollTop = t; q.vp.scrollLeft = l;
      q.last = { top: q.vp.scrollTop, left: q.vp.scrollLeft };
    }
  }
}
const now = () => performance.now();

// The page under the middle of a pane, and how far down it the middle sits (0–1).
function pagePos(p) {
  const vr = p.vp.getBoundingClientRect();
  const cy = vr.top + vr.height / 2;
  let best = null;
  for (const c of p.container.children) {
    const r = c.getBoundingClientRect();
    if (r.bottom < vr.top - 2000) continue;
    if (cy >= r.top && cy <= r.bottom) { best = { c, r }; break; }
    if (r.top > cy) { best = best || { c, r }; break; }
    best = { c, r };
  }
  if (!best) return null;
  const { c, r } = best;
  return { page: Number(c.dataset.page), frac: clamp((cy - r.top) / Math.max(1, r.height), 0, 1) };
}
function setPagePos(q, pos) {
  const card = [...q.container.children].find((c) => Number(c.dataset.page) === Math.min(pos.page, q.doc.numPages))
    || q.container.lastElementChild;
  if (!card) return;
  const vr = q.vp.getBoundingClientRect(), r = card.getBoundingClientRect();
  const frac = Number(card.dataset.page) === pos.page ? pos.frac : 1;
  const t = clamp(q.vp.scrollTop + (r.top + r.height * frac) - (vr.top + vr.height / 2), 0, q.vp.scrollHeight - q.vp.clientHeight);
  if (Math.abs(t - q.vp.scrollTop) < 1) return;
  q.syncTo = { top: t, left: q.vp.scrollLeft };
  q.vp.scrollTop = t;
  q.last = { top: q.vp.scrollTop, left: q.vp.scrollLeft };
}


// Turns or mirrors the current page (or every page). kind: 'right' | 'left' | 'h' | 'v' | 'reset'.
export function flipPages(kind, all = false) {
  const doc = S.doc;
  if (!doc) return;
  doc.notes.flips ||= {};
  const pages = all ? Array.from({ length: doc.numPages }, (_, i) => i + 1) : [doc.view.page];
  let turned = false;
  for (const n of pages) {
    const f = { r: 0, x: false, y: false, ...(doc.notes.flips[n] || {}) };
    if (kind === 'right') { f.r = (f.r + 90) % 360; turned = true; }
    else if (kind === 'left') { f.r = (f.r + 270) % 360; turned = true; }
    else if (kind === 'h') f.x = !f.x;
    else if (kind === 'v') f.y = !f.y;
    else if (kind === 'reset') { turned ||= !!f.r; f.r = 0; f.x = false; f.y = false; }
    if (!f.r && !f.x && !f.y) delete doc.notes.flips[n]; else doc.notes.flips[n] = f;
  }
  markNotesChanged(doc);
  const set = new Set(pages);
  keepPageInPlace(() => {
    for (const c of dom.container.children) {
      if (!set.has(Number(c.dataset.page))) continue;
      applyCardFlip(c, doc);
      if (turned) { c._zoom = null; c._links = false; c.querySelector('.link-layer').replaceChildren(); }
    }
    if (turned) resizeCards();
  });
  scheduleRender();
  const what = all ? 'All pages' : `Page ${doc.view.page}`;
  toast(kind === 'reset' ? `${what}: back to normal` : `${what}: ${{ right: 'turned right', left: 'turned left', h: 'mirrored', v: 'flipped upside down' }[kind]}`);
}


// ---------- wheel-button autoscroll ----------
// Press the wheel button and move the mouse away from the mark: the page scrolls toward
// the cursor, faster the further away it is. Hold and release to stop, or click once to
// keep scrolling until the next click, key or wheel turn.
let auto = null;
function startAutoscroll(e) {
  if (auto) { stopAutoscroll(); return; }
  const mark = $('autoscroll-mark');
  auto = { x: e.clientX, y: e.clientY, cx: e.clientX, cy: e.clientY, t: performance.now(), held: true, moved: false, raf: 0, last: performance.now(), fx: 0, fy: 0 };
  mark.style.left = `${e.clientX}px`; mark.style.top = `${e.clientY}px`;
  mark.classList.remove('hidden');
  document.body.classList.add('autoscrolling');
  const step = (t) => {
    if (!auto) return;
    const dt = Math.min(50, t - auto.last) / 16.7;
    auto.last = t;
    const speed = (d) => { const a = Math.abs(d) - 12; return a <= 0 ? 0 : Math.sign(d) * Math.min(60, (a * a) / 220 + a * 0.06); };
    auto.fy += speed(auto.cy - auto.y) * dt;
    auto.fx += speed(auto.cx - auto.x) * dt;
    const iy = Math.trunc(auto.fy), ix = Math.trunc(auto.fx);
    if (iy || ix) { dom.viewport.scrollTop += iy; dom.viewport.scrollLeft += ix; auto.fy -= iy; auto.fx -= ix; }
    const dy = auto.cy - auto.y, dx = auto.cx - auto.x;
    mark.dataset.dir = Math.abs(dy) < 12 && Math.abs(dx) < 12 ? '' : Math.abs(dy) >= Math.abs(dx) ? (dy > 0 ? 'down' : 'up') : (dx > 0 ? 'right' : 'left');
    auto.raf = requestAnimationFrame(step);
  };
  auto.raf = requestAnimationFrame(step);
}
function stopAutoscroll() {
  if (!auto) return;
  cancelAnimationFrame(auto.raf);
  auto = null;
  $('autoscroll-mark').classList.add('hidden');
  document.body.classList.remove('autoscrolling');
  captureAnchor();
}
window.addEventListener('mousemove', (e) => {
  if (!auto) return;
  auto.cx = e.clientX; auto.cy = e.clientY;
  if (Math.hypot(e.clientX - auto.x, e.clientY - auto.y) > 12) auto.moved = true;
}, { passive: true });
window.addEventListener('mouseup', (e) => {
  if (!auto || !auto.held) return;
  auto.held = false;
  // A quick click without moving keeps scrolling; holding or moving stops on release.
  if (e.button === 1 && (auto.moved || performance.now() - auto.t > 350)) stopAutoscroll();
}, true);
window.addEventListener('mousedown', (e) => { if (auto && !auto.held) { e.preventDefault(); e.stopPropagation(); stopAutoscroll(); } }, true);
window.addEventListener('keydown', () => stopAutoscroll(), true);
window.addEventListener('wheel', () => stopAutoscroll(), { capture: true, passive: true });
window.addEventListener('blur', () => stopAutoscroll());
window.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
