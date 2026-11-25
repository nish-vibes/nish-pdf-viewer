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

const dom = {
  viewport: $('viewport'),
  stage: $('pages-stage'),
  container: $('pages-container'),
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

const MAX_RENDERED = 14;
const MAX_CANVAS_PIXELS = 16_000_000;
let renderGen = 0;
const near = new Set();
let io = null;
let activeRenders = 0;
let renderRaf = 0;
let zoomBusyUntil = 0;

const outScale = () => Math.min(window.devicePixelRatio || 1, 2);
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
    view: { zoom: 1, sheet: false, sheetStep: 0, page: 1, anchor: null, fitMemory: null, initialized: false, lastTurnedSlot: -1 },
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
  if (S.doc === doc && doc.view.initialized) return;
  if (S.doc && S.doc !== doc) {
    saveViewState(S.doc);
    flushNotes(S.doc);
  }
  closeLoupe();
  exitCopyCaptureMode(true);
  emit('doc-switching', S.doc);
  if (S.doc && S.doc !== doc) $('toast').classList.remove('visible');
  S.doc = doc;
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
    anchor = { ...v.anchor };
    restoreAnchor();
  }
  backend.setTitle(`${doc.name} — NiSH PDF Viewer`).catch(() => {});
  emit('doc-activated', doc);
  emit('page-changed');
  if (S.findOpen && dom.findInput.value.trim()) runSearch(dom.findInput.value.trim(), false);
  scheduleRender();
}

function saveViewState(doc) {
  captureAnchor();
  doc.view.anchor = anchor ? { ...anchor } : null;
}

export async function closeDoc(doc = S.doc) {
  if (!doc) return;
  await flushNotes(doc);
  emit('doc-closing', doc);
  const idx = S.docs.indexOf(doc);
  if (idx >= 0) S.docs.splice(idx, 1);
  if (S.doc === doc) {
    S.doc = null;
    const next = S.docs[Math.min(idx, S.docs.length - 1)];
    if (next) activateDoc(next);
    else showEmpty();
  }
  try { await doc.pdf.destroy(); } catch (_) {}
  emit('docs-changed');
}

function showEmpty() {
  renderGen++;
  if (io) io.disconnect();
  near.clear();
  dom.container.replaceChildren();
  dom.container.classList.remove('sheet-spread');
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
      const vp = page.getViewport({ scale: 1 });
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
let anchor = null;
function captureAnchor() {
  if (!S.doc || !dom.container.offsetWidth) return;
  anchor = {
    cx: (dom.viewport.scrollLeft + dom.viewport.clientWidth / 2 - dom.container.offsetLeft) / dom.container.offsetWidth,
    cy: (dom.viewport.scrollTop + dom.viewport.clientHeight / 2 - dom.container.offsetTop) / Math.max(1, dom.container.offsetHeight),
  };
}
function restoreAnchor() {
  if (!S.doc || !anchor) return;
  dom.viewport.scrollLeft = dom.container.offsetLeft + anchor.cx * dom.container.offsetWidth - dom.viewport.clientWidth / 2;
  dom.viewport.scrollTop = dom.container.offsetTop + anchor.cy * dom.container.offsetHeight - dom.viewport.clientHeight / 2;
}
export function preserveCenter(fn) {
  captureAnchor();
  fn();
  syncViewportSizeVars();
  restoreAnchor();
  scheduleRender();
}

export function syncViewportSizeVars() {
  document.documentElement.style.setProperty('--vp-w', `${dom.viewport.clientWidth || innerWidth}px`);
  document.documentElement.style.setProperty('--vp-h', `${dom.viewport.clientHeight || innerHeight}px`);
}

function buildLayout() {
  renderGen++;
  if (io) io.disconnect();
  near.clear();
  for (const c of dom.container.children) c._task?.cancel();
  dom.container.replaceChildren();
  const doc = S.doc;
  if (!doc) return;
  dom.stage.classList.add('has-document');
  dom.empty.style.display = 'none';
  dom.container.classList.toggle('sheet-spread', doc.view.sheet);

  let pages;
  if (doc.view.sheet) {
    const [l, r] = sheetSpreadPages(doc, doc.view.sheetStep);
    pages = r && r !== l ? [l, r] : [l];
  } else {
    pages = Array.from({ length: doc.numPages }, (_, i) => i + 1);
  }
  const frag = document.createDocumentFragment();
  pages.forEach((n, slot) => {
    const card = makeCard(doc, n);
    if (doc.view.sheet && slot === doc.view.lastTurnedSlot) card.classList.add('sheet-turn-flash');
    frag.append(card);
  });
  doc.view.lastTurnedSlot = -1;
  dom.container.append(frag);
  io = new IntersectionObserver(onIntersect, { root: dom.viewport, rootMargin: '1000px 400px' });
  for (const c of dom.container.children) io.observe(c);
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
  card.innerHTML = CARD_HTML;
  card._zoom = null;
  sizeCard(card, doc);
  return card;
}

function sizeCard(card, doc) {
  const z = doc.view.zoom;
  const d = doc.dims[Number(card.dataset.page) - 1] || doc.dims[0];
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

function onIntersect(entries) {
  for (const e of entries) {
    if (e.isIntersecting) near.add(e.target);
    else near.delete(e.target);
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
  const doc = S.doc;
  if (!doc) return;
  const now = performance.now();
  if (now < zoomBusyUntil) { setTimeout(scheduleRender, zoomBusyUntil - now + 10); return; }
  const z = doc.view.zoom;
  const look = lookKey();
  const vr = dom.viewport.getBoundingClientRect();
  const cy = vr.top + vr.height / 2;
  const cx = vr.left + vr.width / 2;
  const todo = [...near]
    .filter((c) => c.isConnected && (c._zoom !== z || c._look !== look) && !c._busy)
    .map((c) => {
      const r = c.getBoundingClientRect();
      return { c, d: Math.hypot((r.top + r.bottom) / 2 - cy, ((r.left + r.right) / 2 - cx) * 0.3) };
    })
    .sort((a, b) => a.d - b.d);
  while (activeRenders < 2 && todo.length) renderCard(todo.shift().c);
  trimRendered();
}

async function renderCard(card) {
  const doc = S.doc;
  const gen = renderGen;
  const z = doc.view.zoom;
  const n = Number(card.dataset.page);
  card._busy = true;
  activeRenders++;
  try {
    const page = await doc.pdf.getPage(n);
    if (gen !== renderGen || !card.isConnected) return;
    const base = page.getViewport({ scale: z });
    let os = outScale();
    if (base.width * base.height * os * os > MAX_CANVAS_PIXELS) os = Math.sqrt(MAX_CANVAS_PIXELS / (base.width * base.height));
    const vp = page.getViewport({ scale: z * os });
    const canvas = document.createElement('canvas');
    canvas.className = 'pdf-canvas';
    canvas.width = Math.max(1, Math.ceil(vp.width));
    canvas.height = Math.max(1, Math.ceil(vp.height));
    const ctx = canvas.getContext('2d', { alpha: false });
    const task = page.render({ canvasContext: ctx, viewport: vp, background: '#ffffff' });
    card._task = task;
    await task.promise;
    card._task = null;
    if (gen !== renderGen || !card.isConnected || doc.view.zoom !== z) return;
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
    if (gen !== renderGen || doc.view.zoom !== z || !card.isConnected) return;
    tdiv.replaceChildren();
    const tl = new pdfjsLib.TextLayer({ textContentSource: tc, container: tdiv, viewport: base });
    card._textLayer = tl;
    await tl.render().catch(() => {});
    const eoc = document.createElement('div');
    eoc.className = 'endOfContent';
    tdiv.append(eoc);
    if (!card._links) buildLinks(card, page);
    applyHighlights(card);
    emit('card-rendered', card);
  } catch (err) {
    if (err?.name !== 'RenderingCancelledException') console.warn('Render failed on page', n, err);
  } finally {
    card._busy = false;
    activeRenders--;
    scheduleRender();
  }
}

function trimRendered() {
  const all = [...dom.container.children];
  let excess = all.filter((c) => c._zoom != null).length - MAX_RENDERED;
  if (excess <= 0) return;
  for (const c of all) {
    if (excess <= 0) break;
    if (c._zoom != null && !near.has(c) && !c._busy) { unrenderCard(c); excess--; }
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
  const vp1 = page.getViewport({ scale: 1 });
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
    const [l, r] = sheetSpreadPages(doc, doc.view.sheetStep);
    const ld = doc.dims[l - 1];
    const rd = r && r !== l ? doc.dims[r - 1] : null;
    const totalW = ld.w + (rd ? rd.w + 4 : 0);
    const maxH = Math.max(ld.h, rd ? rd.h : 0);
    return clamp(Math.min(availW / totalW, availH / maxH), 0.25, 3);
  }
  const d = doc.dims[doc.view.page - 1] || doc.dims[0];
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
    doc.view.sheetStep = pageToSheetStep(doc, target);
    buildLayout();
    centerContainerInViewport('center');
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
let scrollRaf = 0;
dom.viewport.addEventListener('scroll', () => {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; trackCurrentPage(); captureAnchor(); });
}, { passive: true });

function trackCurrentPage() {
  const doc = S.doc;
  if (!doc || doc.view.sheet) return;
  const now = performance.now();
  const speed = Math.abs(dom.viewport.scrollTop - lastScroll.top) / Math.max(1, now - lastScroll.t);
  lastScroll = { t: now, top: dom.viewport.scrollTop };
  const cards = dom.container.children;
  if (!cards.length) return;
  const center = dom.viewport.scrollTop + dom.viewport.clientHeight * 0.45;
  const cTop = dom.container.offsetTop;
  let lo = 0, hi = cards.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const c = cards[mid];
    if (cTop + c.offsetTop + c.offsetHeight < center) lo = mid + 1;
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
    const [l, r] = sheetSpreadPages(doc, doc.view.sheetStep);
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
    const max = maxSheetStep(doc);
    const next = clamp(doc.view.sheetStep + delta, 0, max);
    if (next === doc.view.sheetStep) return;
    doc.view.lastTurnedSlot = delta > 0 ? (next % 2 === 1 ? 0 : 1) : (doc.view.sheetStep % 2 === 1 ? 0 : 1);
    doc.view.sheetStep = next;
    const [l, r] = sheetSpreadPages(doc, next);
    doc.view.page = r ? Math.max(l, r) : l;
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

// ---------- sheet reader: left-to-right staggered half-page turns ----------
const maxSheetStep = (doc) => Math.max(0, doc.numPages - 2);
export function sheetSpreadPages(doc, step) {
  if (doc.numPages <= 1) return [1, null];
  const s = clamp(step, 0, maxSheetStep(doc));
  const left = Math.min(doc.numPages, 1 + 2 * Math.floor((s + 1) / 2));
  const right = Math.min(doc.numPages, 2 + 2 * Math.floor(s / 2));
  return [left, right];
}
function pageToSheetStep(doc, page) {
  if (doc.numPages <= 2 || page <= 2) return 0;
  return clamp(page - 2, 0, maxSheetStep(doc));
}

export function toggleSheetReader() {
  const doc = S.doc;
  if (!doc) return;
  closeLoupe();
  saveViewState(doc);
  doc.view.sheet = !doc.view.sheet;
  if (doc.view.sheet) doc.view.sheetStep = pageToSheetStep(doc, doc.view.page);
  else doc.view.page = sheetSpreadPages(doc, doc.view.sheetStep)[0];
  doc.view.fitMemory = null;
  doc.view.zoom = computeFitZoom(doc);
  buildLayout();
  centerContainerInViewport(doc.view.sheet ? 'center' : 'page');
  pushHistory();
  emit('sheet-changed');
  emit('page-changed');
  toast(doc.view.sheet ? 'Sheet reader' : 'Standard reader');
}

// ---------- view history (undo/redo of zoom, pans and page jumps) ----------
function snapshot() {
  const d = S.doc;
  return { zoom: d.view.zoom, sl: dom.viewport.scrollLeft, st: dom.viewport.scrollTop, page: d.view.page, sheet: d.view.sheet, step: d.view.sheetStep };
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
  const relayout = s.sheet !== d.view.sheet || s.step !== d.view.sheetStep;
  const rezoom = Math.abs(s.zoom - d.view.zoom) > 0.002;
  d.view.zoom = s.zoom; d.view.page = s.page; d.view.sheet = s.sheet; d.view.sheetStep = s.step;
  if (relayout) buildLayout();
  else if (rezoom) resizeCards();
  dom.viewport.scrollLeft = s.sl;
  dom.viewport.scrollTop = s.st;
  scheduleRender();
  emit('page-changed');
  emit('sheet-changed');
}
export function undoView() {
  const d = S.doc;
  if (!d) return;
  if (S.loupe) { closeLoupe(); return; }
  if (d.history.length <= 1) return;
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
  if (doc.view.sheet) {
    const [l, r] = sheetSpreadPages(doc, doc.view.sheetStep);
    if (m.page !== l && m.page !== r) goToPage(m.page, { quiet: true });
  }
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
on('card-rendered', (card) => { if (find.pending) revealPendingMatch(card); });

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
  const vp = page.getViewport({ scale });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, -cropX * scale, -cropY * scale] }).promise;
}

async function renderLoupe() {
  const lp = S.loupe;
  if (!lp || !S.doc) return;
  const d = S.doc.dims[lp.pageNum - 1];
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
  const d = S.doc.dims[pageNum - 1];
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

dom.viewport.addEventListener('mousedown', (e) => {
  if (!S.doc) return;
  if (e.button === 1) e.preventDefault(); // no autoscroll
  if (e.button !== 0 && e.button !== 1) return;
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

  pan = { x: e.clientX, y: e.clientY, sl: dom.viewport.scrollLeft, st: dom.viewport.scrollTop, moved: false, button: e.button };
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
  if (pan) {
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
dom.viewport.addEventListener('wheel', (e) => {
  if (!S.doc) return;
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    const isPinch = e.deltaMode === 0 && (!Number.isInteger(dy) || Math.abs(dy) < 50);
    queueZoom(Math.exp(-dy * (isPinch ? 0.01 : 0.0018)), e.clientX, e.clientY);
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
dom.viewport.addEventListener('touchstart', (e) => {
  if (!S.doc || e.touches.length !== 2) return;
  touchPinch = { d: touchDist(e.touches), z: S.doc.view.zoom };
}, { passive: true });
dom.viewport.addEventListener('touchmove', (e) => {
  if (!touchPinch || e.touches.length !== 2 || !S.doc) return;
  e.preventDefault();
  const x = (e.touches[0].clientX + e.touches[1].clientX) / 2, y = (e.touches[0].clientY + e.touches[1].clientY) / 2;
  const target = touchPinch.z * touchDist(e.touches) / touchPinch.d;
  queueZoom(target / (S.doc.view.zoom * (pinch ? pinch.factor : 1)), x, y);
}, { passive: false });
dom.viewport.addEventListener('touchend', (e) => { if (e.touches.length < 2) touchPinch = null; });

window.addEventListener('resize', () => {
  syncViewportSizeVars();
  restoreAnchor();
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
      const vp = page.getViewport({ scale });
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
    const vp = dom.viewport;
    const follow = S.deskFollow && !!S.doc;
    vp.classList.toggle('desk-follow', follow);
    document.documentElement.dataset.desk = S.deskFollow ? 'follow' : 'still';
    if (!follow) { dom.container.style.removeProperty('--page-gap'); return; }
    const z = S.doc.view.zoom;
    const first = dom.container.firstElementChild;
    const d0 = S.doc.dims[Number(first?.dataset.page || 1) - 1];
    // A4 pages: use the drawn (rounded) page size so the lines sit exactly on the edges.
    const w = first && isA4(d0) ? first.offsetWidth : A4.w * z;
    const h = first && isA4(d0) ? first.offsetHeight : A4.h * z;
    const gx = w / 10, gy = h / 14;
    dom.container.style.setProperty('--page-gap', `${gy / 4}px`);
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
  });
}
export function setDeskFollow(on) {
  S.deskFollow = !!on;
  syncDesk();
  emit('settings-changed');
}
new ResizeObserver(syncDesk).observe(dom.container);
new ResizeObserver(syncDesk).observe(dom.viewport);
new MutationObserver(syncDesk).observe(dom.container, { childList: true, attributes: true, attributeFilter: ['class'] });
on('cards-resized', syncDesk);
on('zoom-changed', syncDesk);
syncDesk();
