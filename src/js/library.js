// The NiSH library: one companion .nishpdf (JSON) per PDF, keyed by the SHA-256 of the
// PDF's bytes, kept in the app's data folder. The PDF itself is never written to.
import { backend } from './backend.js';
import { S, REMEMBER_PAGE_MIN_PAGES, MODES } from './state.js';
import { debounce, toast } from './util.js';

export function newNotes(doc) {
  return {
    format: 'nishpdf-notes',
    version: 1,
    fingerprint: doc.fingerprint,
    fileName: doc.name,
    lastPath: doc.path,
    pageCount: doc.numPages || 0,
    lastPage: 1,
    updatedAt: new Date().toISOString(),
    meta: { composer: '', key: '', tags: [] },
    stamps: [],
    scribbles: {},
    flips: {}, // page -> { r: 0|90|180|270, x: mirrored, y: upside down }
  };
}

function normalizeNotes(n, doc) {
  const base = newNotes(doc);
  const out = { ...base, ...n };
  out.meta = { ...base.meta, ...(n.meta || {}) };
  if (!Array.isArray(out.meta.tags)) out.meta.tags = [];
  if (!Array.isArray(out.stamps)) out.stamps = [];
  if (!out.scribbles || typeof out.scribbles !== 'object') out.scribbles = {};
  if (!out.flips || typeof out.flips !== 'object') out.flips = {};
  out.fingerprint = doc.fingerprint;
  out.fileName = doc.name;
  out.lastPath = doc.path;
  return out;
}

/** Loads notes for a document; carries notes over if the same path had an earlier version. */
export async function loadNotesFor(doc) {
  try {
    const json = await backend.loadNotes(doc.fingerprint);
    if (json) return { notes: normalizeNotes(JSON.parse(json), doc), carried: false, existed: true };
    const byPath = await backend.findNotesByPath(doc.path);
    if (byPath) {
      const prev = JSON.parse(byPath);
      if (prev.fingerprint !== doc.fingerprint && hasContent(prev)) {
        return { notes: normalizeNotes(prev, doc), carried: true, existed: false };
      }
    }
  } catch (err) {
    console.warn('Could not load notes', err);
    toast('Could not read the notes for this file. They are left untouched.');
    const notes = newNotes(doc);
    notes._readFailed = true;
    return { notes, carried: false, existed: false };
  }
  return { notes: newNotes(doc), carried: false, existed: false };
}

export function hasContent(n) {
  if (!n) return false;
  const scribbles = Object.values(n.scribbles || {}).some((a) => Array.isArray(a) && a.length);
  const meta = n.meta && (n.meta.composer || n.meta.key || (n.meta.tags && n.meta.tags.length));
  const page = (n.pageCount || 0) >= REMEMBER_PAGE_MIN_PAGES && (n.lastPage || 1) > 1;
  const flips = Object.keys(n.flips || {}).length > 0;
  return scribbles || flips || (n.stamps && n.stamps.length) || !!meta || page;
}

async function writeNotes(doc) {
  if (!doc || !doc.notes) return;
  if (doc.notes._readFailed) return; // never overwrite notes we could not read
  if (!hasContent(doc.notes) && !doc.notesWritten) return; // keep the library free of empty files
  doc.notes.updatedAt = new Date().toISOString();
  doc.notes.pageCount = doc.numPages;
  try {
    const { _readFailed, ...clean } = doc.notes;
    await backend.saveNotes(doc.fingerprint, JSON.stringify(clean));
    doc.notesWritten = true;
  } catch (err) {
    console.error(err);
    toast('Could not save notes to the NiSH library');
  }
}

export function markNotesChanged(doc) {
  if (!doc) return;
  if (!doc._saveNotes) doc._saveNotes = debounce(() => writeNotes(doc), 600);
  doc._saveNotes();
}

/** Writes pending changes now; resolves once they are on disk. */
export async function flushNotes(doc) {
  if (doc && doc._saveNotes) await doc._saveNotes.flush();
}

export async function flushAllNotes() {
  await Promise.all(S.docs.map((d) => flushNotes(d).catch(() => {})));
}

// ---------- settings ----------
export async function loadSettings() {
  try {
    const raw = await backend.readStore('settings');
    if (raw) {
      const s = JSON.parse(raw);
      S.settings = {
        candlelight: !!s.candlelight,
        reduceContrast: !!s.reduceContrast,
        candleIntensity: Number.isFinite(s.candleIntensity) ? s.candleIntensity : 1,
        mode: MODES.includes(s.mode) ? s.mode : null,
        desk: s.desk === 'still' ? 'still' : 'follow',
        linkMode: s.linkMode === 'pages' ? 'pages' : 'pixels',
        metroBpm: Number.isFinite(s.metroBpm) ? s.metroBpm : 90,
        metroSig: typeof s.metroSig === 'string' ? s.metroSig : '4/4',
        metroSigs: Array.isArray(s.metroSigs) ? s.metroSigs.filter((x) => typeof x === 'string').slice(0, 24) : [],
        clock: s.clock && typeof s.clock === 'object' ? s.clock : null,
        autoUpdate: s.autoUpdate !== false,
        bindings: s.bindings || {},
      };
    }
  } catch (_) {}
  // Candlelight and Reduce contrast come back only as you last set them yourself
  // (candlelight brings its reduced contrast with it).
  S.candlelight = S.settings.candlelight;
  S.reduceContrast = S.settings.reduceContrast || S.settings.candlelight;
  S.candleIntensity = S.settings.candleIntensity ?? 1;
  if (S.settings.mode) S.mode = S.settings.mode;
  S.deskFollow = S.settings.desk !== 'still';
  S.linkMode = S.settings.linkMode === 'pages' ? 'pages' : 'pixels';
}

export const saveSettings = debounce(() => {
  S.settings.candleIntensity = S.candleIntensity;
  S.settings.mode = S.mode;
  S.settings.desk = S.deskFollow ? 'follow' : 'still';
  S.settings.linkMode = S.linkMode;
  backend.writeStore('settings', JSON.stringify(S.settings)).catch(() => {});
}, 300);

// ---------- recent files ----------
export async function loadRecent() {
  try {
    const raw = await backend.readStore('recent');
    S.recent = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(S.recent)) S.recent = [];
  } catch (_) {
    S.recent = [];
  }
}

export function addRecent(doc) {
  const key = doc.path.toLowerCase();
  S.recent = S.recent.filter((r) => r.path.toLowerCase() !== key);
  S.recent.unshift({ path: doc.path, name: doc.name, pages: doc.numPages, openedAt: Date.now() });
  S.recent = S.recent.slice(0, 15);
  backend.writeStore('recent', JSON.stringify(S.recent)).catch(() => {});
}

export function removeRecent(path) {
  const key = path.toLowerCase();
  S.recent = S.recent.filter((r) => r.path.toLowerCase() !== key);
  backend.writeStore('recent', JSON.stringify(S.recent)).catch(() => {});
}
