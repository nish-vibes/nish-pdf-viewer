// Thin wrapper around the native side. In a plain browser (tests, design review)
// a small in-memory stand-in is used instead, so the whole UI can run without Windows.
const T = window.__TAURI__;
export const isNative = !!(T && T.core && T.core.invoke);

const invoke = (cmd, args) => T.core.invoke(cmd, args);

const native = {
  startupFiles: () => invoke('startup_files'),
  updateCheck: () => invoke('update_check'),
  updateInstall: () => invoke('update_install'),
  readFileBytes: async (path) => new Uint8Array(await invoke('read_file_bytes', { path })),
  readText: (path) => invoke('read_text', { path }),
  fileExists: (path) => invoke('file_exists', { path }),
  isZip: (path) => invoke('is_zip', { path }),
  loadNotes: (fingerprint) => invoke('load_notes', { fingerprint }),
  saveNotes: (fingerprint, json) => invoke('save_notes', { fingerprint, json }),
  findNotesByPath: (path) => invoke('find_notes_by_path', { path }),
  readStore: (name) => invoke('read_store', { name }),
  writeStore: (name, json) => invoke('write_store', { name, json }),
  importAudio: (path) => invoke('import_audio', { path }),
  readAudio: async (id) => new Uint8Array(await invoke('read_audio', { id })),
  pickPdfs: () => invoke('pick_pdfs'),
  pickAudio: () => invoke('pick_audio'),
  saveBytes: async (defaultName, filterName, ext, bytes) => {
    const where = await invoke('choose_save_path', { defaultName, filterName, ext });
    if (!where) return null;
    await invoke('write_pending', bytes);
    return where;
  },
  exportBundle: (fingerprint, pdfPath, defaultName) => invoke('export_bundle', { fingerprint, pdfPath, defaultName }),
  importBundle: (path) => invoke('import_bundle', { path }),
  openUrl: (url) => invoke('open_url', { url }),
  reveal: (path) => invoke('reveal', { path }),
  setTitle: (title) => invoke('set_title', { title }),
  winMinimize: () => invoke('win_minimize'),
  winToggleFullscreen: () => invoke('win_toggle_fullscreen'),
  winIsFullscreen: () => invoke('win_is_fullscreen'),
  winToggleMaximize: () => invoke('win_toggle_maximize'),
  winDrag: () => invoke('win_drag'),
  winHide: () => invoke('win_hide'),
  quitApp: () => invoke('quit_app'),
  listen: (event, cb) => T.event.listen(event, cb),
};

// ---------- browser stand-in ----------
const mem = { audio: new Map(), writes: {}, pick: [], pickAudio: [] };
window.__nishMock = mem;
const ls = {
  get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (_) {} },
};
const mock = {
  startupFiles: async () => {
    const q = new URLSearchParams(location.search).getAll('open');
    return q;
  },
  readFileBytes: async (path) => {
    const r = await fetch(path);
    if (!r.ok) throw new Error(`Cannot read ${path}`);
    return new Uint8Array(await r.arrayBuffer());
  },
  readText: async (path) => (await fetch(path)).text(),
  fileExists: async (path) => { try { return (await fetch(path, { method: 'HEAD' })).ok; } catch (_) { return false; } },
  isZip: async () => false,
  loadNotes: async (fp) => ls.get(`nish.notes.${fp}`),
  saveNotes: async (fp, json) => ls.set(`nish.notes.${fp}`, json),
  findNotesByPath: async (path) => {
    let best = null;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k.startsWith('nish.notes.')) continue;
      try {
        const v = JSON.parse(localStorage.getItem(k));
        if ((v.lastPath || '').toLowerCase() === path.toLowerCase() && (!best || v.updatedAt > best.updatedAt)) best = v;
      } catch (_) {}
    }
    return best ? JSON.stringify(best) : null;
  },
  readStore: async (name) => ls.get(`nish.store.${name}`),
  writeStore: async (name, json) => ls.set(`nish.store.${name}`, json),
  importAudio: async (path) => {
    const bytes = new Uint8Array(await (await fetch(path)).arrayBuffer());
    const id = `${path.split('/').pop().replace(/[^\w.-]/g, '_')}`;
    mem.audio.set(id, bytes);
    return { id, name: path.split('/').pop() };
  },
  readAudio: async (id) => {
    if (!mem.audio.has(id)) throw new Error('missing audio');
    return mem.audio.get(id);
  },
  pickPdfs: async () => mem.pick.splice(0),
  pickAudio: async () => mem.pickAudio.splice(0),
  saveBytes: async (defaultName, _f, _e, bytes) => { mem.writes[defaultName] = bytes; return defaultName; },
  exportBundle: async (_fp, _p, name) => { mem.writes[name] = 'bundle'; return name; },
  importBundle: async () => { throw new Error('Bundles need the Windows app'); },
  openUrl: async (url) => { mem.lastUrl = url; },
  reveal: async () => {},
  setTitle: async (t) => { document.title = t; },
  winMinimize: async () => { mem.minimized = (mem.minimized || 0) + 1; },
  winToggleFullscreen: async () => {
    if (document.fullscreenElement) { await document.exitFullscreen().catch(() => {}); return false; }
    await document.documentElement.requestFullscreen().catch(() => {});
    return !!document.fullscreenElement;
  },
  winIsFullscreen: async () => !!document.fullscreenElement,
  winToggleMaximize: async () => {},
  winDrag: async () => {},
  winHide: async () => { mem.hidden = (mem.hidden || 0) + 1; window.dispatchEvent(new CustomEvent('nish-mock', { detail: 'went-background' })); },
  quitApp: async () => { mem.quit = true; },
  listen: async (event, cb) => {
    const h = (e) => { if (e.detail === event) cb({ payload: null }); };
    window.addEventListener('nish-mock', h);
    return () => window.removeEventListener('nish-mock', h);
  },
};

export const backend = isNative ? native : mock;
