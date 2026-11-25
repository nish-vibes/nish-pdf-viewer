// Audio stamps: a speaker pinned to a spot on a page. Click opens a popover with
// play/pause, restart and 80% / 100% speed. Drag the speaker to move it.
import { S } from './state.js';
import { $, toast, svgIcon, ICONS } from './util.js';
import { on } from './bus.js';
import { markNotesChanged } from './library.js';
import { backend } from './backend.js';

const cont = () => S.pane.container; // the active pane's pages
const pop = $('stamp-pop');
const playBtn = $('sp-play');
const audio = new Audio();
audio.preload = 'auto';
const urls = new Map(); // audio id -> blob url
let activeId = null;    // stamp id loaded in the player
let openId = null;      // stamp id whose popover is open
let drag = null;

const stamps = () => S.doc?.notes?.stamps || [];
const findStamp = (id) => stamps().find((s) => s.id === id);
const stampEl = (id) => cont().querySelector(`.audio-stamp[data-id="${id}"]`);

function renderStamps() {
  cont().querySelectorAll('.audio-stamp').forEach((e) => e.remove());
  if (!S.doc) return;
  for (const s of stamps()) {
    const card = cont().querySelector(`.page-card[data-page="${s.page}"]`);
    if (!card) continue;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'audio-stamp';
    b.dataset.id = s.id;
    b.style.left = `${s.x * 100}%`;
    b.style.top = `${s.y * 100}%`;
    b.setAttribute('aria-label', `Audio: ${s.name}`);
    b.title = `${s.name} · drag to move`;
    b.append(svgIcon(ICONS.speaker));
    b.addEventListener('pointerdown', onStampDown);
    b.addEventListener('mousedown', (e) => e.stopPropagation());
    b.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); toggleStampPopover(s.id); }
    });
    card.append(b);
  }
  syncUi();
}
on('cards-built', renderStamps);
on('doc-switching', () => { closeStampPopover(); stopAudio(); });
on('doc-closing', (doc) => { if (doc === S.doc) { closeStampPopover(); stopAudio(); } });

function onStampDown(e) {
  if (e.button !== 0) return;
  e.stopPropagation();
  e.preventDefault();
  const el = e.currentTarget;
  el.setPointerCapture(e.pointerId);
  drag = { id: el.dataset.id, el, card: el.closest('.page-card'), sx: e.clientX, sy: e.clientY, moved: false };
}

window.addEventListener('pointermove', (e) => {
  if (!drag) return;
  if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 5) {
    drag.moved = true;
    drag.el.classList.add('is-dragging');
    if (openId === drag.id) closeStampPopover();
  }
  if (!drag.moved) return;
  const r = drag.card.getBoundingClientRect();
  const x = Math.min(0.97, Math.max(0.03, (e.clientX - r.left) / r.width));
  const y = Math.min(0.97, Math.max(0.03, (e.clientY - r.top) / r.height));
  drag.el.style.left = `${x * 100}%`;
  drag.el.style.top = `${y * 100}%`;
  const s = findStamp(drag.id);
  if (s) { s.x = Math.round(x * 10000) / 10000; s.y = Math.round(y * 10000) / 10000; }
});

window.addEventListener('pointerup', () => {
  if (!drag) return;
  const d = drag;
  drag = null;
  d.el.classList.remove('is-dragging');
  if (d.moved) markNotesChanged(S.doc);
  else toggleStampPopover(d.id);
});

// ---------- popover ----------
function placePopover() {
  if (!openId) return;
  const el = stampEl(openId);
  if (!el) { closeStampPopover(); return; }
  const r = el.getBoundingClientRect();
  const pw = pop.offsetWidth || 272, ph = pop.offsetHeight || 96;
  let x = r.left + r.width / 2 - pw / 2;
  let y = r.bottom + 8;
  if (y + ph > innerHeight - 12) y = r.top - ph - 8;
  x = Math.max(12, Math.min(innerWidth - pw - 12, x));
  pop.style.left = `${Math.round(x)}px`;
  pop.style.top = `${Math.round(Math.max(12, y))}px`;
}

export function toggleStampPopover(id) {
  if (openId === id) closeStampPopover();
  else openStampPopover(id);
}

function openStampPopover(id) {
  const s = findStamp(id);
  if (!s) return;
  closeStampPopover();
  openId = id;
  $('sp-name').textContent = s.name;
  pop.classList.remove('hidden');
  stampEl(id)?.classList.add('is-open');
  syncUi();
  syncSeek();
  placePopover();
}

export function closeStampPopover() {
  if (!openId) return;
  stampEl(openId)?.classList.remove('is-open');
  openId = null;
  pop.classList.add('hidden');
}
export const isStampPopoverOpen = () => !!openId;

document.addEventListener('scroll', placePopover, { passive: true, capture: true });
window.addEventListener('resize', placePopover);
pop.addEventListener('mousedown', (e) => e.stopPropagation());
document.addEventListener('mousedown', (e) => {
  if (openId && !e.target.closest('#stamp-pop, .audio-stamp')) closeStampPopover();
});

// ---------- playback ----------
async function urlFor(s) {
  if (urls.has(s.audio)) return urls.get(s.audio);
  const bytes = await backend.readAudio(s.audio);
  const ext = (s.audio.split('.').pop() || 'mp3').toLowerCase();
  const type = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', opus: 'audio/ogg', webm: 'audio/webm' }[ext] || 'audio/mpeg';
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  urls.set(s.audio, url);
  return url;
}

async function playStamp(s, fromStart = false) {
  try {
    if (activeId !== s.id) {
      audio.src = await urlFor(s);
      activeId = s.id;
      fromStart = true;
    }
    if (fromStart) audio.currentTime = 0;
    audio.playbackRate = s.speed || 1;
    audio.preservesPitch = true;
    await audio.play();
  } catch (err) {
    console.warn(err);
    toast(`Could not play ${s.name}`);
  }
  syncUi();
}

function stopAudio() {
  audio.pause();
  activeId = null;
  syncUi();
  syncSeek();
}

function syncUi() {
  const playing = !audio.paused && !audio.ended;
  cont().querySelectorAll('.audio-stamp').forEach((el) => {
    el.classList.toggle('is-playing', playing && el.dataset.id === activeId);
  });
  if (!openId) return;
  const s = findStamp(openId);
  const here = playing && activeId === openId;
  playBtn.classList.toggle('playing', here);
  playBtn.setAttribute('aria-label', here ? 'Pause' : 'Play');
  const speed = s?.speed || 1;
  $('sp-speed').querySelectorAll('[data-speed]').forEach((b) => {
    const on = Number(b.dataset.speed) === speed;
    b.setAttribute('aria-selected', String(on));
    b.setAttribute('aria-checked', String(on));
  });
}
['play', 'pause', 'ended'].forEach((ev) => audio.addEventListener(ev, syncUi));

// ---------- scrub bar (shows once this stamp's audio is loaded) ----------
const seek = $('sp-seek'), bar = $('sp-bar');
let scrubbing = false, seekRaf = 0;
const fmt = (t) => {
  if (!Number.isFinite(t) || t < 0) t = 0;
  const m = Math.floor(t / 60), sec = Math.floor(t % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
};
function syncSeek() {
  const show = !!openId && activeId === openId && Number.isFinite(audio.duration) && audio.duration > 0;
  const wasHidden = seek.classList.contains('hidden');
  seek.classList.toggle('hidden', !show);
  if (wasHidden === show) placePopover();
  if (!show) return;
  const f = audio.currentTime / audio.duration;
  if (!scrubbing) bar.value = String(Math.round(f * 1000));
  bar.style.setProperty('--fill', `${(Number(bar.value) / 10).toFixed(2)}%`);
  $('sp-cur').textContent = fmt(scrubbing ? (Number(bar.value) / 1000) * audio.duration : audio.currentTime);
  $('sp-dur').textContent = fmt(audio.duration);
}
function seekLoop() {
  syncSeek();
  seekRaf = !audio.paused && !audio.ended ? requestAnimationFrame(seekLoop) : 0;
}
audio.addEventListener('play', () => { cancelAnimationFrame(seekRaf); seekLoop(); });
['loadedmetadata', 'durationchange', 'pause', 'ended', 'seeked', 'emptied'].forEach((ev) => audio.addEventListener(ev, syncSeek));
bar.addEventListener('input', () => {
  scrubbing = true;
  if (Number.isFinite(audio.duration)) audio.currentTime = (Number(bar.value) / 1000) * audio.duration;
  syncSeek();
});
bar.addEventListener('change', () => { scrubbing = false; syncSeek(); });
bar.addEventListener('keydown', (e) => e.stopPropagation());

playBtn.addEventListener('click', () => {
  const s = findStamp(openId);
  if (!s) return;
  if (activeId === s.id && !audio.paused) audio.pause();
  else playStamp(s);
});
$('sp-restart').addEventListener('click', () => {
  const s = findStamp(openId);
  if (s) playStamp(s, true);
});
$('sp-speed').querySelectorAll('[data-speed]').forEach((b) => {
  b.addEventListener('click', () => {
    const s = findStamp(openId);
    if (!s) return;
    s.speed = Number(b.dataset.speed);
    if (activeId === s.id) audio.playbackRate = s.speed;
    markNotesChanged(S.doc);
    syncUi();
  });
});

// ---------- adding and removing ----------
export async function stampAudioPaths(paths, where = {}) {
  const doc = S.doc;
  if (!doc) { toast('Open a PDF before stamping audio'); return; }
  const page = Math.max(1, Math.min(doc.numPages, where.page || doc.view.page));
  for (const path of paths) {
    let info;
    try {
      info = await backend.importAudio(path);
    } catch (err) {
      toast(`Could not add ${String(path).split(/[\\/]/).pop()}`);
      continue;
    }
    const samePage = doc.notes.stamps.filter((s) => s.page === page).length;
    const s = {
      id: `st-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      page,
      x: typeof where.x === 'number' ? Math.min(0.95, Math.max(0.05, where.x)) : 0.94,
      y: typeof where.y === 'number' ? Math.min(0.96, Math.max(0.04, where.y)) : Math.min(0.92, 0.05 + samePage * 0.055),
      name: info.name,
      audio: info.id,
      speed: 1,
    };
    doc.notes.stamps.push(s);
    markNotesChanged(doc);
    toast(`Stamped ${s.name} on page ${page}`);
  }
  renderStamps();
}

export function removeOpenStamp() {
  const doc = S.doc;
  if (!doc || !openId) return false;
  const i = doc.notes.stamps.findIndex((s) => s.id === openId);
  if (i < 0) return false;
  const [s] = doc.notes.stamps.splice(i, 1);
  if (activeId === s.id) stopAudio();
  closeStampPopover();
  markNotesChanged(doc);
  renderStamps();
  toast(`Removed ${s.name}`, {
    action: {
      label: 'Undo',
      run: () => { doc.notes.stamps.splice(i, 0, s); markNotesChanged(doc); if (S.doc === doc) renderStamps(); },
    },
  });
  return true;
}
