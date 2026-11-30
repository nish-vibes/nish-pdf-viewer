// Scribble: pen, highlighter and eraser on a separate layer per page. Strokes are saved
// in the PDF's companion notes, never in the PDF.
import { S } from './state.js';
import { $, toast } from './util.js';
import { on, emit } from './bus.js';
import { markNotesChanged } from './library.js';
import { backend } from './backend.js';
import { drawStrokes, drawStroke, PEN_WIDTH, HIGHLIGHTER_WIDTH } from './scribble-draw.js';

const tools = $('scribble-tools');
const cont = () => S.pane.container; // the active pane's pages
let live = null; // { card, page, stroke }

const dpr = () => Math.min(window.devicePixelRatio || 1, 2);
const strokesFor = (page, doc = S.doc) => (doc?.notes?.scribbles?.[page]) || [];

export function redrawCard(card) {
  const doc = card._doc || S.doc; // the file this page belongs to (any pane)
  if (!doc) return;
  const cv = card.querySelector('.scribble-canvas');
  if (!cv) return;
  const page = Number(card.dataset.page);
  const strokes = strokesFor(page, doc);
  const hasLive = live && live.card === card;
  if (!strokes.length && !hasLive) {
    if (cv.width) { cv.width = 0; cv.height = 0; }
    return;
  }
  const w = Math.max(1, Math.round(card.clientWidth * dpr()));
  const h = Math.max(1, Math.round(card.clientHeight * dpr()));
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  drawStrokes(ctx, strokes, w, h);
  if (hasLive) drawStroke(ctx, live.stroke, w, h);
}

function redrawVisible() {
  for (const c of cont().children) if (c._zoom != null || strokesFor(Number(c.dataset.page)).length) redrawCard(c);
}

on('card-rendered', redrawCard);
on('card-unrendered', (c) => { const cv = c.querySelector('.scribble-canvas'); if (cv) { cv.width = 0; cv.height = 0; } });
let resizeTimer = null;
on('cards-resized', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(redrawVisible, 120); });
on('cards-built', () => requestAnimationFrame(redrawVisible));

// ---------- mode ----------
export function setScribbling(onOff) {
  if (onOff && !S.doc) return;
  S.scribbling = onOff;
  document.body.classList.toggle('scribbling', onOff);
  document.body.classList.toggle('tool-eraser', onOff && S.scribbleTool === 'eraser');
  tools.classList.toggle('hidden', !onOff);
  $('btn-scribble').setAttribute('aria-pressed', String(onOff));
  if (onOff) {
    emit('laser-off');
    if (S.scribblesHidden) setHidden(false);
    window.getSelection()?.removeAllRanges();
  }
  live = null;
}
export const toggleScribbling = () => setScribbling(!S.scribbling);

function setTool(t) {
  S.scribbleTool = t;
  tools.querySelectorAll('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === t)));
  document.body.classList.toggle('tool-eraser', S.scribbling && t === 'eraser');
}
function setColor(c) {
  S.scribbleColor = c;
  tools.querySelectorAll('[data-color]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.color === c)));
  if (S.scribbleTool === 'eraser') setTool('pen');
}
function setHidden(h) {
  S.scribblesHidden = h;
  document.body.classList.toggle('scribbles-hidden', h);
  $('scr-hide').setAttribute('aria-pressed', String(h));
  $('scr-hide').setAttribute('aria-label', h ? 'Show scribbles' : 'Hide scribbles');
}

tools.addEventListener('mousedown', (e) => e.stopPropagation());
tools.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
tools.querySelectorAll('[data-color]').forEach((b) => b.addEventListener('click', () => setColor(b.dataset.color)));
$('scr-undo').addEventListener('click', () => undoStroke());
$('scr-hide').addEventListener('click', () => setHidden(!S.scribblesHidden));
$('scr-done').addEventListener('click', () => setScribbling(false));

// ---------- drawing ----------
function norm(card, e) {
  const r = card.getBoundingClientRect();
  return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
}

function undoStack(doc) {
  if (!doc._scrUndo) { doc._scrUndo = []; doc._scrRedo = []; }
  return doc._scrUndo;
}

$('workspace').addEventListener('pointerdown', (e) => {
  if (!S.scribbling || e.button !== 0 || !S.doc) return;
  const card = e.target.closest('.page-card');
  if (!card || !e.target.classList.contains('scribble-canvas')) return;
  e.preventDefault();
  e.stopPropagation();
  e.target.setPointerCapture(e.pointerId);
  const page = Number(card.dataset.page);
  if (S.scribbleTool === 'eraser') {
    live = { card, page, erasing: true, removed: [] };
    eraseAt(card, page, norm(card, e));
    return;
  }
  const hl = S.scribbleTool === 'highlighter';
  live = { card, page, stroke: { t: hl ? 'hl' : 'pen', c: S.scribbleColor, w: hl ? HIGHLIGHTER_WIDTH : PEN_WIDTH, p: [norm(card, e)] } };
  redrawCard(card);
});

$('workspace').addEventListener('pointermove', (e) => {
  if (!live) return;
  const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
  if (live.erasing) {
    for (const ev of events) eraseAt(live.card, live.page, norm(live.card, ev));
    return;
  }
  const pts = live.stroke.p;
  for (const ev of events) {
    const p = norm(live.card, ev);
    const last = pts[pts.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.0007) pts.push(p);
  }
  redrawCard(live.card);
});

function endStroke() {
  if (!live) return;
  const doc = S.doc;
  const l = live;
  live = null;
  if (l.erasing) {
    if (l.removed.length) {
      undoStack(doc).push({ seq: ++S.histSeq, type: 'erase', page: l.page, items: l.removed }); doc._scrRedo.length = 0;
      doc._scrRedo = [];
      markNotesChanged(doc);
    }
    return;
  }
  const s = l.stroke;
  s.p = s.p.map(([x, y]) => [Math.round(x * 100000) / 100000, Math.round(y * 100000) / 100000]);
  const scr = doc.notes.scribbles;
  (scr[l.page] ||= []).push(s);
  undoStack(doc).push({ seq: ++S.histSeq, type: 'add', page: l.page, stroke: s }); doc._scrRedo.length = 0;
  doc._scrRedo = [];
  markNotesChanged(doc);
  redrawCard(l.card);
}
$('workspace').addEventListener('pointerup', endStroke);
$('workspace').addEventListener('pointercancel', endStroke);

function distToSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function eraseAt(card, page, [nx, ny]) {
  const list = S.doc.notes.scribbles[page];
  if (!list || !list.length) return;
  const w = card.clientWidth, h = card.clientHeight;
  const px = nx * w, py = ny * h;
  const radius = 8;
  let hit = false;
  for (let i = list.length - 1; i >= 0; i--) {
    const s = list[i];
    const tol = radius + (s.w * w) / 2;
    const pts = s.p;
    let touched = pts.length === 1 && Math.hypot(pts[0][0] * w - px, pts[0][1] * h - py) < tol;
    for (let j = 1; j < pts.length && !touched; j++) {
      if (distToSeg(px, py, pts[j - 1][0] * w, pts[j - 1][1] * h, pts[j][0] * w, pts[j][1] * h) < tol) touched = true;
    }
    if (touched) {
      live.removed.push({ index: i, stroke: s });
      list.splice(i, 1);
      hit = true;
    }
  }
  if (hit) redrawCard(card);
}

export function undoStroke() {
  const doc = S.doc;
  if (!doc) return false;
  const st = undoStack(doc);
  const op = st.pop();
  if (!op) { toast('Nothing to undo'); return false; }
  const scr = doc.notes.scribbles;
  if (op.type === 'add') {
    const list = scr[op.page] || [];
    const i = list.lastIndexOf(op.stroke);
    if (i >= 0) list.splice(i, 1);
  } else {
    const list = (scr[op.page] ||= []);
    [...op.items].reverse().forEach(({ index, stroke }) => list.splice(Math.min(index, list.length), 0, stroke));
  }
  doc._scrRedo.push(op);
  markNotesChanged(doc);
  const card = cont().querySelector(`.page-card[data-page="${op.page}"]`);
  if (card) redrawCard(card);
  return true;
}

export function redoStroke() {
  const doc = S.doc;
  if (!doc || !doc._scrRedo?.length) return false;
  const op = doc._scrRedo.pop();
  const scr = doc.notes.scribbles;
  const list = (scr[op.page] ||= []);
  if (op.type === 'add') list.push(op.stroke);
  else for (const { stroke } of op.items) { const i = list.indexOf(stroke); if (i >= 0) list.splice(i, 1); }
  undoStack(doc).push(op);
  markNotesChanged(doc);
  const card = cont().querySelector(`.page-card[data-page="${op.page}"]`);
  if (card) redrawCard(card);
  return true;
}

export const strokeUndoSeq = () => { const st = S.doc?._scrUndo; return st?.length ? st[st.length - 1].seq || 0 : -1; };
export const strokeRedoSeq = () => { const st = S.doc?._scrRedo; return st?.length ? st[st.length - 1].seq || 0 : Infinity; };

on('doc-activated', () => { live = null; if (!S.doc) setScribbling(false); });

// ---------- export a PDF copy with scribbles drawn in ----------
let pdfLibPromise = null;
function loadPdfLib() {
  if (window.PDFLib) return Promise.resolve(window.PDFLib);
  pdfLibPromise ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = new URL('../vendor/pdf-lib.min.js', import.meta.url).href;
    s.onload = () => resolve(window.PDFLib);
    s.onerror = () => reject(new Error('pdf-lib failed to load'));
    document.head.append(s);
  });
  return pdfLibPromise;
}

function hexToRgb(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// Maps a point on the page as displayed (u, v in 0–1) to unrotated page space,
// measured from the crop box's top-left corner.
function toPageSpace(u, v, rot, W, H) {
  switch (((rot % 360) + 360) % 360) {
    case 90: return [v * W, H - u * H];
    case 180: return [(1 - u) * W, (1 - v) * H];
    case 270: return [(1 - v) * W, u * H];
    default: return [u * W, v * H];
  }
}

export async function exportScribbledPdf() {
  const doc = S.doc;
  if (!doc) return;
  const pages = Object.entries(doc.notes.scribbles || {}).filter(([, l]) => l && l.length);
  if (!pages.length) { toast('This PDF has no scribbles yet'); return; }
  try {
    const { PDFDocument, rgb, LineCapStyle, BlendMode } = await loadPdfLib();
    const pdf = await PDFDocument.load(doc.bytes, { ignoreEncryption: true, updateMetadata: false });
    for (const [pageStr, strokes] of pages) {
      const idx = Number(pageStr) - 1;
      if (idx < 0 || idx >= pdf.getPageCount()) continue;
      const page = pdf.getPage(idx);
      const rot = page.getRotation().angle || 0;
      const box = page.getCropBox();
      const W = box.width, H = box.height;
      const shownW = rot % 180 === 0 ? W : H;
      for (const s of [...strokes].sort((a, b) => (a.t === 'hl' ? -1 : 0) - (b.t === 'hl' ? -1 : 0))) {
        const pts = s.p.map(([u, v]) => toPageSpace(u, v, rot, W, H));
        if (pts.length === 1) pts.push([pts[0][0] + 0.01, pts[0][1]]);
        const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`).join(' ');
        const [r, g, b] = hexToRgb(s.c || '#D9443A');
        page.drawSvgPath(d, {
          x: box.x, y: box.y + H,
          borderColor: rgb(r, g, b),
          borderWidth: Math.max(0.3, (s.w || PEN_WIDTH) * shownW),
          borderOpacity: s.t === 'hl' ? 0.32 : 1,
          borderLineCap: s.t === 'hl' ? LineCapStyle.Butt : LineCapStyle.Round,
          blendMode: s.t === 'hl' ? BlendMode.Multiply : BlendMode.Normal,
        });
      }
    }
    const bytes = await pdf.save();
    const base = doc.name.replace(/\.pdf$/i, '');
    const where = await backend.saveBytes(`${base} (scribbles).pdf`, 'PDF', 'pdf', bytes);
    if (where) toast('Exported a PDF with your scribbles');
  } catch (err) {
    console.error(err);
    toast('Could not export this PDF with scribbles');
  }
}
