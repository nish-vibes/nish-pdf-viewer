// Automatic updates: a quiet check 20 s after start and every 6 h. A newer version is downloaded
// in the background; nothing is shown until it is ready, then a toast offers "Restart now".
// Switch off with "Update automatically" in the sidebar. The app does nothing in the browser.
import { S } from './state.js';
import { backend, isNative } from './backend.js';
import { saveSettings } from './library.js';
import { toast, $ } from './util.js';

const FIRST = 20 * 1000;
const EVERY = 6 * 3600 * 1000;
let busy = false;
let ready = null; // version waiting to be installed

function offer(version) {
  ready = version;
  toast(`Updated to ${version} — restart to use it`, { action: { label: 'Restart now', run: () => backend.updateInstall().catch(() => toast('Could not install the update')) }, duration: 15000 });
}

async function check() {
  if (busy || !S.settings.autoUpdate) return;
  if (ready) return offer(ready);
  busy = true;
  try {
    const v = await backend.updateCheck();
    if (v) offer(v);
  } catch (_) { /* offline or nothing published: try again later */ } finally { busy = false; }
}

export function initUpdates() {
  const box = $('auto-update');
  box.checked = S.settings.autoUpdate !== false;
  box.addEventListener('change', () => { S.settings.autoUpdate = box.checked; saveSettings(); if (box.checked) check(); });
  if (!isNative) { $('sb-update').classList.add('hidden'); return; }
  setTimeout(() => { check(); setInterval(check, EVERY); }, FIRST);
}
