const { chromium } = require('playwright');
const out = []; const check = (n, ok, x='') => out.push(`${ok?'PASS':'FAIL'}  ${n}${x?'  — '+x:''}`);
(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, permissions: ['clipboard-read','clipboard-write'] });
  const page = await ctx.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type()==='error') errors.push(m.text()); });
  const S = (f, a) => page.evaluate(f, a);
  const shot = (n) => page.screenshot({ path: `tests/${n}.png` });
  await page.goto((process.env.NISH_URL || 'http://127.0.0.1:8123/src/index.html') + '?open=/test-fixtures/etude-48.pdf');
  await page.waitForFunction(() => [...document.querySelectorAll('.pdf-canvas')].some(c => c.width > 0));
  await page.waitForTimeout(500);
  // loupe
  const b = await page.locator('.page-card[data-page="1"]').boundingBox();
  await page.keyboard.down('Shift');
  await page.mouse.move(b.x + 60, b.y + 120); await page.mouse.down();
  await page.mouse.move(b.x + 300, b.y + 250, { steps: 6 }); await page.mouse.up();
  await page.keyboard.up('Shift');
  await page.waitForTimeout(600);
  check('shift+drag opens zoom loupe', await S(() => getComputedStyle(document.getElementById('zoom-popover')).display === 'block'));
  await page.screenshot({ path: 'tests/x1-loupe.png' });
  await page.keyboard.press('Escape');
  // magnifier copy
  await page.mouse.move(700, 500);
  await page.keyboard.press('Control+c');
  check('Ctrl+C without selection enters magnifier copy', await S(() => document.body.classList.contains('copy-capture-active')));
  await page.mouse.move(b.x + 60, b.y + 60); await page.mouse.down();
  await page.mouse.move(b.x + 300, b.y + 120, { steps: 5 }); await page.mouse.up();
  await page.waitForTimeout(1200);
  const types = await S(async () => { try { const items = await navigator.clipboard.read(); return items.flatMap(i => i.types).join(','); } catch (e) { return 'err ' + e.message; } });
  check('region copied to clipboard as image', types.includes('image/png'), types);
  // text select + copy
  await S(() => { const sp = document.querySelector('.page-card[data-page="1"] .textLayer span'); const r = document.createRange(); r.selectNodeContents(sp); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await page.keyboard.press('Control+c');
  await page.waitForTimeout(300);
  const txt = await S(() => navigator.clipboard.readText());
  check('Ctrl+C copies selected text', txt.includes('Etude'), txt);
  await S(() => getSelection().removeAllRanges());
  // print preparation (stub print)
  await S(() => { window.__printed = 0; window.print = () => { window.__printed = document.querySelectorAll('#print-root img').length; }; });
  await page.keyboard.press('Control+p');
  await page.waitForFunction(() => window.__printed > 0, null, { timeout: 30000 }).catch(() => {});
  check('print renders every page', (await S(() => window.__printed)) === 48, String(await S(() => window.__printed)));
  // dark mode invert applies to page
  await S(() => document.querySelector('[data-mode="dark"]').click());
  await page.waitForTimeout(1200);
  const darkPx = await S(() => {
    const cs = [...document.querySelectorAll('.page-card')].filter((c) => c._zoom != null).map((c) => c.querySelector('.pdf-canvas'));
    return cs.map((c) => { const d = c.getContext('2d').getImageData(4, 4, 1, 1).data; return d[0]; });
  });
  check('dark mode is drawn into every rendered page', darkPx.length > 0 && darkPx.every((v) => v < 60), `corner red=${darkPx.join(',')}`);
  await S(() => __nish.goToPage(30, { instant: true }));
  await page.waitForTimeout(1500);
  const darkPx2 = await S(() => [...document.querySelectorAll('.page-card')].filter((c) => c._zoom != null).map((c) => c.querySelector('.pdf-canvas').getContext('2d').getImageData(4, 4, 1, 1).data[0]));
  check('pages drawn later are dark too', darkPx2.length > 0 && darkPx2.every((v) => v < 60), `corner red=${darkPx2.join(',')}`);
  await S(() => document.querySelector('[data-mode="light"]').click());
  await page.waitForTimeout(1200);
  const lightPx = await S(() => [...document.querySelectorAll('.page-card')].filter((c) => c._zoom != null && c._look === 'paper').map((c) => c.querySelector('.pdf-canvas').getContext('2d').getImageData(4, 4, 1, 1).data[0]));
  check('switching back to Light redraws pages light', lightPx.length > 0 && lightPx.every((v) => v > 240), `corner red=${lightPx.join(',')}`);
  // the desk colour is really painted after every switch, wherever you scroll
  const want = { light: [106, 110, 118], night: [34, 37, 42], dark: [34, 37, 42] };
  let deskOk = true; const deskLog = [];
  for (const [m, pg] of [['night', 5], ['light', 20], ['dark', 33], ['light', 2], ['night', 44]]) {
    await S((x) => document.querySelector(`[data-mode="${x}"]`).click(), m);
    await page.waitForTimeout(150);
    await S((n) => __nish.goToPage(n, { instant: true }), pg);
    await page.waitForTimeout(250);
    const b64 = (await page.screenshot({ clip: { x: 1380, y: 600, width: 2, height: 2 } })).toString('base64');
    const px = await S(async (d) => {
      const img = new Image(); img.src = 'data:image/png;base64,' + d; await img.decode();
      const c = document.createElement('canvas'); c.width = 2; c.height = 2; const x = c.getContext('2d'); x.drawImage(img, 0, 0);
      return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3);
    }, b64);
    deskLog.push(`${m}:${px.join('.')}`);
    if (m === 'light' ? px[0] < 100 : px[0] > 80) deskOk = false;
  }
  check('desk colour is painted right after every mode switch', deskOk, deskLog.join(' '));
  check('mode is remembered', (await S(() => localStorage.getItem('nish.mode'))) === 'night');
  // candlelight intensity slider
  await page.mouse.move(700, 30); await page.waitForTimeout(250);
  await page.click('#btn-candle');
  await page.mouse.move(10, 400); await page.waitForTimeout(100);
  await page.hover('#btn-candle'); await page.waitForTimeout(450);
  check('hovering the candle button shows the intensity slider', await S(() => !document.getElementById('candle-pop').classList.contains('hidden')));
  await S(() => { const r = document.getElementById('candle-range'); r.value = '160'; r.dispatchEvent(new Event('input')); });
  check('slider sets the light intensity', (await S(() => getComputedStyle(document.documentElement).getPropertyValue('--candle').trim())) === '1.6');
  await page.mouse.move(700, 500); await page.waitForTimeout(900);
  check('slider hides after the pointer leaves', await S(() => document.getElementById('candle-pop').classList.contains('hidden')));
  await shot('x-candle');
  await S(() => { __nish.run('candlelight'); });
  // zoom in a lot, canvas capped
  for (let i = 0; i < 12; i++) await page.keyboard.press('Control+=');
  await page.waitForTimeout(1200);
  const big = await S(() => { const c = [...document.querySelectorAll('.pdf-canvas')].find(c => c.width > 0); return c ? c.width * c.height : 0; });
  check('high zoom stays within canvas limit', big > 0 && big <= 16_000_001, String(big));
  await page.keyboard.press('Control+0');
  // laser: tap space toggles
  await page.mouse.move(700, 400);
  await page.keyboard.press('Space');
  check('tap Space toggles laser', await S(() => document.body.classList.contains('laser-active')));
  await page.keyboard.press('Space');
  check('tap Space again turns it off', await S(() => !document.body.classList.contains('laser-active')));
  // metadata survives closing and reopening
  await S(() => __nish.S.doc.notes.meta.composer = '');
  await page.mouse.move(700, 30); await page.waitForTimeout(250);
  await page.click('#btn-file'); await page.waitForTimeout(150);
  await page.click('#fp-composer'); await page.keyboard.type('Sor');
  await page.click('#fp-key'); await page.keyboard.type('E minor');
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
  const path = await S(() => __nish.S.doc.path);
  await S(async () => { await __nish.closeDoc(); });
  await S((p) => __nish.openPath(p), path);
  await page.waitForTimeout(600);
  await page.mouse.move(700, 30); await page.waitForTimeout(250);
  await page.click('#btn-file'); await page.waitForTimeout(150);
  check('composer and key show again after reopening', (await page.inputValue('#fp-composer')) === 'Sor' && (await page.inputValue('#fp-key')) === 'E minor', `${await page.inputValue('#fp-composer')} | ${await page.inputValue('#fp-key')}`);
  await page.keyboard.press('Escape');
  // narrow windows: the header folds up, stays clear of the window buttons and sits level with them
  for (const w of [1400, 760, 560]) {
    await page.setViewportSize({ width: w, height: 700 }); await page.waitForTimeout(400);
    await page.mouse.move(w - 40, 20); await page.waitForTimeout(450);
    const r = await S(() => { const b = document.getElementById('top-hud-bar'), h = b.getBoundingClientRect(), i = document.getElementById('win-island').getBoundingClientRect(); return { fits: b.scrollWidth <= b.clientWidth + 1, clear: h.right <= i.left - 4, level: Math.abs(h.top - i.top) < 0.5 && Math.abs(h.height - i.height) < 0.5 }; });
    check(`header at ${w}px fits, sits level with the window buttons and clear of them`, r.fits && r.clear && r.level, JSON.stringify(r));
  }
  await page.setViewportSize({ width: 1400, height: 900 }); await page.waitForTimeout(300);
  // Escape minimises once nothing is open
  await page.mouse.move(700, 450); await page.waitForTimeout(200);
  const min0 = await S(() => window.__nishMock.minimized || 0);
  await page.mouse.move(700, 30); await page.waitForTimeout(250);
  await page.click('#btn-print'); await page.waitForTimeout(100);
  await page.keyboard.press('Escape');
  check('Escape closes an open menu first', (await S(() => window.__nishMock.minimized || 0)) === min0 && await S(() => document.getElementById('print-menu').classList.contains('hidden')));
  await S(() => { window.__fsCalls = 0; document.documentElement.requestFullscreen = async () => { window.__fsCalls++; }; window.__nish.S.fullscreen = true; document.documentElement.classList.add('is-fullscreen'); });
  await page.keyboard.press('Escape'); await page.waitForTimeout(150);
  check('in full screen, Escape goes back to windowed', (await S(() => window.__nishMock.minimized || 0)) === min0 && await S(() => window.__fsCalls === 1 && !window.__nish.S.fullscreen && !document.documentElement.classList.contains('is-fullscreen')));
  await page.keyboard.press('Escape');
  check('Escape then minimises the window', (await S(() => window.__nishMock.minimized || 0)) === min0 + 1);
  // the sidebar: a click on the pages closes it; hovering the left edge peeks an icon that opens it
  await S(() => window.__nish.run('sidebar')); await page.waitForTimeout(300);
  check('sidebar open', await S(() => window.__nish.S.sidebarOpen));
  await page.mouse.click(900, 450); await page.waitForTimeout(400);
  check('clicking the pages closes the sidebar', await S(() => !window.__nish.S.sidebarOpen));
  await page.mouse.move(400, 450); await page.waitForTimeout(100);
  check('no peek icon away from the edge', await S(() => !document.getElementById('sb-peek').classList.contains('show')));
  await page.mouse.move(8, 500, { steps: 4 }); await page.waitForTimeout(250);
  check('hovering the left edge peeks the sidebar icon', await S(() => document.getElementById('sb-peek').classList.contains('show')));
  await page.mouse.move(30, 500, { steps: 3 }); await page.waitForTimeout(50);
  await page.click('#sb-peek'); await page.waitForTimeout(400);
  check('clicking the peek icon opens the sidebar', await S(() => window.__nish.S.sidebarOpen && !document.getElementById('sb-peek').classList.contains('show')));
  await page.mouse.click(900, 450); await page.waitForTimeout(400);
  // touchpad pinch (small Ctrl+wheel steps) zooms smoothly around the pointer
  await page.mouse.move(700, 450);
  const zA = await S(() => __nish.S.doc.view.zoom);
  for (let k = 0; k < 8; k++) { await S(() => document.getElementById('viewport').dispatchEvent(new WheelEvent('wheel', { deltaY: -3.7, ctrlKey: true, clientX: 700, clientY: 450, bubbles: true, cancelable: true }))); await page.waitForTimeout(16); }
  await page.waitForTimeout(250);
  const zB = await S(() => __nish.S.doc.view.zoom);
  check('touchpad pinch zooms in', zB > zA * 1.25 && zB < zA * 1.45, `${zA} -> ${zB}`);
  await page.keyboard.press('Control+0'); await page.waitForTimeout(400);
  // workspace grid: follows the pages, lined up with A4-sized squares; or stays still
  const grid = () => S(() => { const v = document.getElementById('viewport'), cs = getComputedStyle(v), vr = v.getBoundingClientRect();
    const mx = parseFloat(cs.getPropertyValue('--mx')), my = parseFloat(cs.getPropertyValue('--my')), ox = parseFloat(cs.getPropertyValue('--ox')), oy = parseFloat(cs.getPropertyValue('--oy'));
    const on = (a, m) => { const r = ((a % m) + m) % m; return Math.min(r, m - r) < 0.6; };
    const cards = [...document.querySelectorAll('.page-card')].slice(0, 3);
    return { follow: v.classList.contains('desk-follow'), attach: cs.backgroundAttachment, aligned: cards.every((c) => { const r = c.getBoundingClientRect(); return on(r.left - vr.left + v.scrollLeft - ox, mx) && on(r.top - vr.top + v.scrollTop - oy, my) && on(r.right - vr.left + v.scrollLeft - ox, mx); }) }; });
  let g = await grid();
  check('grid follows the pages by default and every page edge sits on a line', g.follow && g.attach.startsWith('local') && g.aligned, JSON.stringify(g));
  await page.keyboard.press('Control+='); await page.waitForTimeout(500);
  g = await grid();
  check('grid stays lined up after zooming', g.aligned, JSON.stringify(g));
  await page.keyboard.press('Control+0'); await page.waitForTimeout(300);
  await S(() => __nish.run('sidebar'));
  await page.waitForTimeout(300);
  await page.click('#sb-desk [data-desk="still"]'); await page.waitForTimeout(500);
  g = await grid();
  check('"Stays still" keeps the grid fixed', !g.follow && g.attach.startsWith('scroll'), JSON.stringify(g));
  check('grid choice is saved', (await S(() => JSON.parse(window.__nishMock.store?.settings || window.__nishMock.writes?.settings || '{}').desk || __nish.S.settings.desk)) === 'still');
  await page.click('#sb-desk [data-desk="follow"]'); await page.waitForTimeout(200);
  await S(() => __nish.run('sidebar'));
  await page.waitForTimeout(300);
  // window island and background mode
  await page.mouse.move(1380, 20); await page.waitForTimeout(200);
  check('window buttons appear at the top right', await S(() => document.getElementById('win-island').classList.contains('visible')));
  await shot('x-island');
  await page.mouse.move(700, 500);
  await page.keyboard.press('Control+w');
  await page.waitForTimeout(600);
  check('Ctrl+W hides the window and closes the files', (await S(() => window.__nishMock.hidden)) === 1 && (await S(() => __nish.S.docs.length)) === 0);
  check('the sidebar and bindings button are in the sidebar', await S(() => !!document.querySelector('#sidebar #sb-bindings-btn')));
  console.log(out.join('\n')); console.log('errors:', errors.join('\n') || 'none');
  await browser.close();
})();
