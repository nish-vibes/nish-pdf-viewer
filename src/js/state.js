// Shared app state. Everything here lives for the session; what is persisted goes
// through library.js (notes per PDF, settings, recent files).
export const HUD_TOP_MARGIN = 96;
export const HUD_HIDE_DELAY_MS = 2000;
export const REMEMBER_PAGE_MIN_PAGES = 23; // more than 22 pages
export const MODES = ['light', 'night', 'dark'];
export const MODE_LABELS = { light: 'Light', night: 'Night', dark: 'Dark' };

export const S = {
  docs: [],          // open documents (sidebar "Open" order)
  doc: null,         // active document
  mode: matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'light',
  candlelight: false,
  reduceContrast: false,
  candleIntensity: 1, // 0.2 – 1.6, 1 = the original look
  histSeq: 0,         // one timeline for undo: view changes and scribble strokes
  linkScroll: false,  // side by side: scrolling one pane scrolls them all
  linkMode: 'pixels', // 'pixels' (same distance) or 'pages' (same page and spot on it)
  deskFollow: true,   // workspace grid follows the pages (lined up with A4) or stays still
  sidebarOpen: false,

  // HUD
  pointerY: 9999, pointerX: 0, pointerInWindow: false,
  hudShown: false, hudHideTimer: null, hudHovered: false, hudInputFocused: false,
  hudDismissed: false, metroDismissed: false, dismissOrigin: { x: 0, y: 0 }, dismissRequireReenterTop: false,

  // tools
  findOpen: false,
  scribbling: false,
  scribbleTool: 'pen',
  scribbleColor: '#D9443A',
  scribblesHidden: false,
  copyCaptureMode: false,
  laserToggled: false, laserHeld: false, laserDownAt: 0, laserKey: null,
  laserX: -200, laserY: -200, laserTrail: [],
  windowControlsHot: false, fullscreen: false,

  settings: { candlelight: false, reduceContrast: false, candleIntensity: 1, mode: null, desk: 'follow', linkMode: 'pixels', autoUpdate: true, bindings: {} },
  recent: [],
};

// ---------- actions & default key bindings ----------
export const ACTIONS = [
  { id: 'nextPage', group: 'Pages', label: 'Next page', keys: ['ArrowRight', 'PageDown'] },
  { id: 'prevPage', group: 'Pages', label: 'Previous page', keys: ['ArrowLeft', 'PageUp'] },
  { id: 'firstPage', group: 'Pages', label: 'First page', keys: ['Home'] },
  { id: 'lastPage', group: 'Pages', label: 'Last page', keys: ['End'] },
  { id: 'goToPage', group: 'Pages', label: 'Go to page', keys: ['Ctrl+G'] },
  { id: 'scrollDown', group: 'Pages', label: 'Scroll down', keys: ['ArrowDown'] },
  { id: 'scrollUp', group: 'Pages', label: 'Scroll up', keys: ['ArrowUp'] },

  { id: 'fit', group: 'View', label: 'Fit page', keys: ['F'] },
  { id: 'sheetReader', group: 'View', label: 'Column ↔ last page-turning view', keys: ['M'] },
  { id: 'view-column', group: 'View', label: 'View: Column', keys: [] },
  { id: 'view-row', group: 'View', label: 'View: Left to right', keys: [] },
  { id: 'view-single', group: 'View', label: 'View: One page', keys: [] },
  { id: 'view-book', group: 'View', label: 'View: Book (two pages)', keys: [] },
  { id: 'view-double', group: 'View', label: 'View: Double sheet', keys: [] },
  { id: 'view-half', group: 'View', label: 'View: Single sheet', keys: [] },
  { id: 'sidebar', group: 'View', label: 'Show sidebar', keys: ['Ctrl+B'] },
  { id: 'rotateRight', group: 'View', label: 'Turn page right 90°', keys: [] },
  { id: 'rotateLeft', group: 'View', label: 'Turn page left 90°', keys: [] },
  { id: 'flipH', group: 'View', label: 'Mirror page (flip horizontally)', keys: [] },
  { id: 'flipV', group: 'View', label: 'Page upside down (flip vertically)', keys: [] },
  { id: 'linkScroll', group: 'View', label: 'Link scrolling (side by side)', keys: ['Ctrl+L'] },
  { id: 'fullscreen', group: 'View', label: 'Full screen', keys: ['F11'] },
  { id: 'zoomIn', group: 'View', label: 'Zoom in', keys: ['Ctrl+=', 'Ctrl++'] },
  { id: 'zoomOut', group: 'View', label: 'Zoom out', keys: ['Ctrl+-'] },
  { id: 'actualSize', group: 'View', label: 'Actual size', keys: ['Ctrl+0'] },
  { id: 'candlelight', group: 'View', label: 'Candlelight', keys: [] },
  { id: 'reduceContrast', group: 'View', label: 'Reduce contrast', keys: [] },
  { id: 'cycleMode', group: 'View', label: 'Next appearance (Light, Night, Dark)', keys: [] },

  { id: 'laser', group: 'Tools', label: 'Laser pointer (hold or tap)', keys: ['Space', 'L'] },
  { id: 'scribble', group: 'Tools', label: 'Scribble', keys: ['S'] },
  { id: 'stampAudio', group: 'Tools', label: 'Stamp audio on this page', keys: [] },
  { id: 'metronome', group: 'Tools', label: 'Start or stop metronome', keys: [] },
  { id: 'find', group: 'Tools', label: 'Find', keys: ['Ctrl+F'] },
  { id: 'magnifierCopy', group: 'Tools', label: 'Copy (magnifier when nothing is selected)', keys: ['Ctrl+C'] },
  { id: 'undo', group: 'Tools', label: 'Undo (strokes and view, newest first)', keys: ['Ctrl+Z'] },
  { id: 'redo', group: 'Tools', label: 'Redo', keys: ['Ctrl+Y', 'Ctrl+Shift+Z'] },

  { id: 'open', group: 'Files', label: 'Open file', keys: ['Ctrl+O'] },
  { id: 'hideApp', group: 'Files', label: 'Close the window (keeps running in the background)', keys: ['Ctrl+Q', 'Ctrl+W'] },
  { id: 'close', group: 'Files', label: 'Close the current file', keys: [] },
  { id: 'nextDoc', group: 'Files', label: 'Next open file', keys: ['Ctrl+Tab'] },
  { id: 'prevDoc', group: 'Files', label: 'Previous open file', keys: ['Ctrl+Shift+Tab'] },
  { id: 'print', group: 'Files', label: 'Print', keys: ['Ctrl+P'] },
  { id: 'bindings', group: 'Files', label: 'Change bindings', keys: ['Ctrl+,'] },
];

export function keysFor(actionId) {
  const custom = S.settings.bindings[actionId];
  if (Array.isArray(custom)) return custom;
  return ACTIONS.find((a) => a.id === actionId)?.keys || [];
}

export function actionForCombo(combo) {
  for (const a of ACTIONS) {
    if (keysFor(a.id).includes(combo)) return a.id;
  }
  return null;
}
