// Entry point: wiring, keyboard, drag and drop, startup files.
import { backend, isNative } from './backend.js';
import { S, actionForCombo } from './state.js';
import { $, toast, comboFromEvent } from './util.js';
import { on, emit } from './bus.js';
import { loadSettings, loadRecent, flushNotes, flushAllNotes } from './library.js';
import {
  openPath, closeDoc, activateDoc, stepPage, goToPage, openPageInput, scrollBy, toggleFitView, fitAndCenter,
  toggleSheetReader, setZoom, toggleFind, closeFind, undoView, redoView, viewUndoSeq, viewRedoSeq, flipPages, setView, printDoc, enterCopyCaptureMode,
  exitCopyCaptureMode, closeLoupe, syncViewportSizeVars, pushHistory, getCard, showBeside, hidePane, docsInView,
} from './viewer.js';
import {
  syncAppearance, initReduceContrastTable, generatePaperTexture, refreshBindingHints, startLaserLoop,
  renderEmptyRecent, toggleSidebar, toggleLinkScroll, isFlipMenuOpen, closeFlipMenu, isViewMenuOpen, closeViewMenu, toggleCandlelight, toggleReduceContrast, cycleMode, toggleMetronome,
  openBindings, closeBindings, isBindingsOpen, isBindingsListening, handleBindingKey, laserKeyDown, laserKeyUp,
  isFilePopOpen, closeFilePop, dismissAllWorkspaceControls, syncLaser, isPrintMenuOpen, closePrintMenu, hideCandlePop,
  stopMetronome,
} from './chrome.js';
import { toggleScribbling, setScribbling, undoStroke, redoStroke, strokeUndoSeq, strokeRedoSeq } from './scribble.js';
import { initUpdates } from './updates.js';
import { stampAudioPaths, isStampPopoverOpen, closeStampPopover, removeOpenStamp } from './stamps.js';

on('close-find', closeFind);

async function openFromDialog() {
  const paths = await backend.pickPdfs();
  for (const p of paths || []) await openPath(p);
}

async function stampFromDialog() {
  if (!S.doc) return;
  const paths = await backend.pickAudio();
  if (paths && paths.length) stampAudioPaths(paths, { page: S.doc.view.page });
}

function cycleDoc(delta) {
  if (S.docs.length < 2 || !S.doc) return;
  const i = S.docs.indexOf(S.doc);
  activateDoc(S.docs[(i + delta + S.docs.length) % S.docs.length]);
}

const RUN = {
  nextPage: () => stepPage(1),
  prevPage: () => stepPage(-1),
  firstPage: () => { pushHistory(); goToPage(1, { instant: true }); pushHistory(); },
  lastPage: () => { if (S.doc) { pushHistory(); goToPage(S.doc.numPages, { instant: true }); pushHistory(); } },
  goToPage: () => openPageInput(),
  scrollDown: () => scrollBy(110),
  scrollUp: () => scrollBy(-110),
  fit: () => toggleFitView(),
  sheetReader: () => toggleSheetReader(),
  'view-column': () => setView('column'),
  'view-row': () => setView('row'),
  'view-single': () => setView('single'),
  'view-book': () => setView('book'),
  'view-double': () => setView('double'),
  'view-half': () => setView('half'),
  sidebar: () => toggleSidebar(),
  linkScroll: () => toggleLinkScroll(),
  rotateRight: () => flipPages('right'),
  rotateLeft: () => flipPages('left'),
  flipH: () => flipPages('h'),
  flipV: () => flipPages('v'),
  zoomIn: () => S.doc && setZoom(S.doc.view.zoom * 1.15),
  zoomOut: () => S.doc && setZoom(S.doc.view.zoom / 1.15),
  actualSize: () => setZoom(1, { center: true }),
  candlelight: () => toggleCandlelight(),
  reduceContrast: () => toggleReduceContrast(),
  cycleMode: () => cycleMode(),
  scribble: () => toggleScribbling(),
  stampAudio: () => stampFromDialog(),
  metronome: () => toggleMetronome(),
  find: () => toggleFind(),
  // One timeline: Ctrl+Z undoes whichever came last, a stroke or a view change.
  undo: () => (strokeUndoSeq() > viewUndoSeq() ? undoStroke() : undoView()),
  redo: () => (strokeRedoSeq() < viewRedoSeq() ? redoStroke() : redoView()),
  open: () => openFromDialog(),
  close: () => closeDoc(),
  nextDoc: () => cycleDoc(1),
  prevDoc: () => cycleDoc(-1),
  print: () => printDoc(),
  bindings: () => openBindings(),
  magnifierCopy: () => { if (!copySelection()) enterCopyCaptureMode(); },
  laser: () => { S.laserToggled = !S.laserToggled; syncLaser(); },
  hideApp: () => goBackground(),
  fullscreen: () => toggleFullscreen(),
};

// ---------- window: frameless, own buttons, background instead of quitting ----------
async function toggleFullscreen() {
  try { S.fullscreen = !!(await backend.winToggleFullscreen()); } catch (_) {}
  document.documentElement.classList.toggle('is-fullscreen', S.fullscreen);
  $('win-full').setAttribute('aria-pressed', String(S.fullscreen));
  $('win-full').setAttribute('aria-label', S.fullscreen ? 'Leave full screen' : 'Full screen');
}
$('win-min').addEventListener('click', () => backend.winMinimize().catch(() => {}));
const strip = $('drag-strip');
strip.addEventListener('mousedown', (e) => { if (e.button === 0 && e.detail === 1) backend.winDrag().catch(() => {}); });
strip.addEventListener('dblclick', () => backend.winToggleMaximize().catch(() => {}));
$('win-island').addEventListener('mousedown', (e) => e.stopPropagation());

let goingBackground = false;
async function goBackground() {
  if (goingBackground) return;
  goingBackground = true;
  try { await backend.winHide(); } catch (_) { goingBackground = false; }
}

// The window is hidden (Ctrl+Q / Ctrl+W, the close button, Alt+F4): write notes and
// close the files, so the next PDF opens on its own in a fresh window.
async function onWentBackground() {
  goingBackground = false;
  S.fullscreen = false;
  document.documentElement.classList.remove('is-fullscreen');
  $('win-full').setAttribute('aria-pressed', 'false');
  if (isStampPopoverOpen()) closeStampPopover();
  if (S.copyCaptureMode) exitCopyCaptureMode(true);
  if (S.loupe) closeLoupe();
  closeFilePop(); closePrintMenu(); hideCandlePop(true); closeFind();
  if (isBindingsOpen()) closeBindings();
  if (S.scribbling) setScribbling(false);
  S.laserToggled = false; S.laserHeld = false; syncLaser();
  stopMetronome();
  await flushAllNotes();
  for (const d of [...S.docs]) await closeDoc(d);
}

async function onQuitRequested() {
  await flushAllNotes();
  backend.quitApp().catch(() => {});
}

// Last chance to write notes if the page goes away some other way.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushAllNotes(); });
window.addEventListener('pagehide', () => { flushAllNotes(); });
export function run(action) { RUN[action]?.(); }

// Header and other buttons that name an action
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-action]');
  if (!b || b.disabled) return;
  if (b.dataset.action === 'fit') { fitAndCenter(); return; }
  run(b.dataset.action);
});

function copySelection() {
  const text = window.getSelection()?.toString() || '';
  if (!text.trim()) return false;
  navigator.clipboard.writeText(text).then(() => toast('Copied'), () => document.execCommand('copy'));
  return true;
}

function selectAllText() {
  const range = document.createRange();
  range.selectNodeContents(S.pane.container);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function handleEscape() {
  if (isStampPopoverOpen()) return closeStampPopover();
  if (S.copyCaptureMode) return exitCopyCaptureMode();
  if (S.loupe) return closeLoupe();
  if (isFilePopOpen()) return closeFilePop();
  if (isPrintMenuOpen()) return closePrintMenu();
  if (isFlipMenuOpen()) return closeFlipMenu();
  if (isViewMenuOpen()) return closeViewMenu();
  if (S.findOpen) return closeFind();
  if (S.scribbling) return setScribbling(false);
  if (S.laserToggled || S.laserHeld) { S.laserToggled = false; S.laserHeld = false; return syncLaser(); }
  // Nothing left to close: Escape leaves full screen, or minimises a window.
  dismissAllWorkspaceControls(S.pointerX, S.pointerY);
  if (S.fullscreen) toggleFullscreen();
  else backend.winMinimize().catch(() => {});
}

window.addEventListener('keydown', (e) => {
  if (isBindingsListening()) { handleBindingKey(e); return; }
  if (!$('password-backdrop').classList.contains('hidden')) return;
  if (isBindingsOpen()) { if (e.key === 'Escape') { e.preventDefault(); closeBindings(); } return; }
  const combo = comboFromEvent(e);
  if (!combo) return;
  const tag = document.activeElement?.tagName;
  const inInput = tag === 'INPUT' || tag === 'TEXTAREA';

  if (e.key === 'Escape') { e.preventDefault(); if (inInput) document.activeElement.blur(); handleEscape(); return; }
  if (combo === 'Ctrl+S') {
    e.preventDefault();
    if (S.doc) { flushNotes(S.doc); toast('Saved automatically to your NiSH library'); }
    return;
  }
  const action = actionForCombo(combo);
  if (inInput) {
    if (action === 'find' || action === 'bindings') { e.preventDefault(); run(action); }
    return;
  }
  if (combo === 'Ctrl+A') { e.preventDefault(); selectAllText(); return; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && isStampPopoverOpen()) { e.preventDefault(); removeOpenStamp(); return; }
  // Number keys jump to a page: 1 = page 1; type 1 then 2 quickly for page 12.
  if (!action && /^[0-9]$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey && S.doc) {
    e.preventDefault();
    typePageDigit(e.key);
    return;
  }
  if (!action) {
    if (e.ctrlKey && ['p', 'f', 'g', 'o', 's', 'r', 'j', 'h', 'u'].includes(e.key.toLowerCase())) e.preventDefault(); // keep browser shortcuts away
    return;
  }
  e.preventDefault();
  if (action === 'laser') { laserKeyDown(e, combo); return; }
  run(action);
});

let pageDigits = '', pageDigitTimer = null;
function typePageDigit(d) {
  clearTimeout(pageDigitTimer);
  const next = pageDigits + d;
  pageDigits = Number(next) >= 1 && Number(next) <= S.doc.numPages ? next : (d === '0' ? '' : d);
  if (!pageDigits) return;
  if (next.length === 1 || pageDigits.length === 1) pushHistory();
  goToPage(Number(pageDigits), { instant: true });
  pageDigitTimer = setTimeout(() => { pageDigits = ''; pushHistory(); }, 900);
}

window.addEventListener('keyup', (e) => { laserKeyUp(e); });

// Block the webview's own context menu and zoom; keep text selection menus out of the way.
window.addEventListener('contextmenu', (e) => { if (!e.target.closest('input, textarea')) e.preventDefault(); });

// ---------- drag and drop ----------
const AUDIO_RE = /\.(mp3|wav|ogg|m4a|flac|aac|opus|webm)$/i;
async function handleDroppedPaths(paths, x, y) {
  const docs = paths.filter((p) => /\.(pdf|nishpdf)$/i.test(p));
  const audio = paths.filter((p) => AUDIO_RE.test(p));
  for (const p of docs) await openPath(p);
  if (audio.length) {
    if (!S.doc) { toast('Open a PDF before stamping audio'); return; }
    const card = document.elementFromPoint(x, y)?.closest('.page-card');
    if (card) {
      const r = card.getBoundingClientRect();
      stampAudioPaths(audio, { page: Number(card.dataset.page), x: (x - r.left) / r.width, y: (y - r.top) / r.height });
    } else {
      stampAudioPaths(audio, { page: S.doc.view.page });
    }
  }
  if (!docs.length && !audio.length) toast('Drop a PDF, a .nishpdf file or an audio file');
}

async function wireNativeEvents() {
  const overlay = $('drop-overlay');
  await backend.listen('open-files', (e) => { (e.payload || []).forEach((p) => openPath(p)); });
  await backend.listen('went-background', () => { onWentBackground(); });
  await backend.listen('quit-requested', () => { onQuitRequested(); });
  await backend.listen('tauri://drag-enter', () => overlay.classList.add('active'));
  await backend.listen('tauri://drag-leave', () => overlay.classList.remove('active'));
  await backend.listen('tauri://drag-drop', (e) => {
    overlay.classList.remove('active');
    const { paths = [], position = { x: 0, y: 0 } } = e.payload || {};
    const dpr = window.devicePixelRatio || 1;
    handleDroppedPaths(paths, position.x / dpr, position.y / dpr);
  });
}

// ---------- startup ----------
async function init() {
  initReduceContrastTable();
  generatePaperTexture();
  await Promise.all([loadSettings(), loadRecent()]);
  syncAppearance();
  emit('settings-loaded');
  initUpdates();
  refreshBindingHints();
  syncViewportSizeVars();
  startLaserLoop();
  renderEmptyRecent();
  $('empty-state').style.display = 'flex';
  emit('doc-activated', null);
  if (isNative) {
    try { await wireNativeEvents(); } catch (err) { console.error(err); }
    backend.winIsFullscreen().then((f) => { S.fullscreen = !!f; document.documentElement.classList.toggle('is-fullscreen', S.fullscreen); }).catch(() => {});
  } else {
    backend.listen('went-background', () => { onWentBackground(); });
  }
  const files = await backend.startupFiles().catch(() => []);
  for (const f of files) await openPath(f);
  window.__nish = { S, openPath, closeDoc, activateDoc, goToPage, run, getCard, handleDroppedPaths, onQuitRequested, showBeside, hidePane, docsInView };
}

init();
