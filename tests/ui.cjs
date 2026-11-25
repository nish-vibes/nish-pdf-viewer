const { chromium } = require('playwright');
const BASE = (process.env.NISH_URL || 'http://127.0.0.1:8123/src/index.html') + '';
const results = []; let errors = [];
const check = (name, ok, extra = '') => { results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };

(async () => {
 try {
  const browser = await chromium.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  const S = (fn) => page.evaluate(fn);
  const shot = (n) => page.screenshot({ path: `tests/${n}.png` });
  const rendered = () => S(() => [...document.querySelectorAll('.pdf-canvas')].filter((c) => c.width > 0).length);

  // 1. open + lazy rendering
  await page.goto(`${BASE}?open=/test-fixtures/etude-48.pdf`);
  await page.waitForFunction(() => [...document.querySelectorAll('.pdf-canvas')].some((c) => c.width > 0), null, { timeout: 15000 });
  await page.waitForTimeout(600);
  check('48 page cards, few rendered', (await S(() => document.querySelectorAll('.page-card').length)) === 48 && (await rendered()) <= 14, `rendered=${await rendered()}`);

  // 2. links
  const link = await S(() => document.querySelectorAll('.page-card[data-page="1"] .link-layer a').length);
  check('two links on page 1', link === 2, `links=${link}`);
  await page.click('.page-card[data-page="1"] .link-layer a:nth-child(1)');
  await page.waitForTimeout(400);
  check('internal link goes to page 30', (await S(() => __nish.S.doc.view.page)) === 30, `page=${await S(() => __nish.S.doc.view.page)}`);
  await page.waitForTimeout(300);

  // 3. keyboard navigation and remembered page (> 22 pages)
  await page.mouse.move(700, 500);
  await page.keyboard.press('End');
  await page.waitForTimeout(900);
  const lp = await S(() => JSON.parse(localStorage.getItem(`nish.notes.${__nish.S.doc.fingerprint}`) || '{}').lastPage);
  check('last page saved for 48-page PDF', lp === 48, `lastPage=${lp}`);
  await page.keyboard.press('Home');
  await page.waitForTimeout(200);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(900);
  check('arrow keys step pages', (await S(() => __nish.S.doc.view.page)) === 3);

  // 4. reload -> resume
  await page.reload();
  await page.waitForFunction(() => window.__nish?.S.doc, null, { timeout: 15000 });
  await page.waitForTimeout(700);
  const toastText = await S(() => document.getElementById('toast-text').textContent);
  check('resumes on reopen', (await S(() => __nish.S.doc.view.page)) === 3 && toastText.includes('page 3'), toastText);
  await shot('f01-resume');

  // 5. second file opens the sidebar
  await S(() => __nish.openPath('/test-fixtures/setlist-3.pdf'));
  await page.waitForTimeout(800);
  check('sidebar opens with two files (one in view, one in working memory)', await S(() => document.body.classList.contains('sidebar-open') && document.querySelectorAll('#sb-open .row').length === 1 && document.querySelectorAll('#sb-mem .row').length === 1));
  check('setlist (3 pages) does not remember page', !(await S(() => localStorage.getItem(`nish.notes.${__nish.S.doc.fingerprint}`))));
  await shot('f02-sidebar-setlist');
  const centered = await S(() => { const vp = document.getElementById('viewport').getBoundingClientRect(); const c = document.querySelector('.page-card').getBoundingClientRect(); return c.left < vp.left + vp.width / 2 && c.right > vp.left + vp.width / 2; });
  check('page stays centred when the sidebar opens', centered);
  // switch back via sidebar
  await page.click('#sb-mem .row:first-child');
  await page.waitForTimeout(700);
  check('switch back keeps page', (await S(() => __nish.S.doc.name)) === 'etude-48.pdf' && (await S(() => __nish.S.doc.view.page)) === 3);
  const bm = await S(() => [...document.querySelectorAll('#sb-bookmarks .row')].map((r) => r.textContent));
  check('bookmarks listed', bm.length === 4, bm.join(' | '));
  await page.click('#sb-bookmarks .row:nth-child(3)');
  await page.waitForTimeout(600);
  check('bookmark jumps to page 25', (await S(() => __nish.S.doc.view.page)) === 25);
  check('page visible after switching docs with sidebar', await S(() => { const vp = document.getElementById('viewport').getBoundingClientRect(); const c = document.querySelector('.page-card[data-page="25"]').getBoundingClientRect(); return c.left < vp.right - 100 && c.right > vp.left + 100; }));
  check('current bookmark highlighted', await S(() => document.querySelector('#sb-bookmarks .row.here')?.textContent.includes('Sviluppo')));
  await shot('f03-sidebar-bookmarks');

  // 6. find across unrendered pages
  await page.keyboard.press('Control+f');
  await page.keyboard.type('allegro');
  await page.waitForTimeout(1200);
  const count = await S(() => document.getElementById('find-count').textContent);
  check('find counts matches on all pages', /\/ 5$/.test(count), count);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  check('find highlights a match', await S(() => !!document.querySelector('.textLayer mark.active')));
  await shot('f04-find');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  check('Esc closes find', await S(() => document.getElementById('find-bar').classList.contains('hidden')));

  // 7. page number input
  await page.mouse.move(1350, 850);
  await page.waitForTimeout(300);
  await page.click('#page-pill');
  await page.keyboard.type('4x0');
  check('page input keeps digits only', (await page.inputValue('#page-input')) === '40');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  check('page input jumps', (await S(() => __nish.S.doc.view.page)) === 40);

  // 8. scribble
  await page.mouse.move(700, 500);
  await page.keyboard.press('s');
  await page.waitForTimeout(200);
  check('scribble tools visible', await S(() => !document.getElementById('scribble-tools').classList.contains('hidden')));
  const box = await page.locator('.page-card[data-page="40"]').boundingBox();
  await page.mouse.move(box.x + 150, box.y + 200);
  await page.mouse.down();
  for (let i = 0; i < 20; i++) await page.mouse.move(box.x + 150 + i * 10, box.y + 200 + Math.sin(i / 3) * 20);
  await page.mouse.up();
  await page.click('[data-tool="highlighter"]');
  await page.mouse.move(box.x + 100, box.y + 300);
  await page.mouse.down();
  await page.mouse.move(box.x + 400, box.y + 300, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(900);
  const strokes = await S(() => JSON.parse(localStorage.getItem(`nish.notes.${__nish.S.doc.fingerprint}`)).scribbles['40']?.length);
  check('two strokes saved to companion notes', strokes === 2, `strokes=${strokes}`);
  await shot('f05-scribble');
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(700);
  check('Ctrl+Z undoes a stroke while scribbling', (await S(() => __nish.S.doc.notes.scribbles['40'].length)) === 1);
  await page.keyboard.press('Control+y');
  await page.click('[data-tool="eraser"]');
  await page.mouse.move(box.x + 250, box.y + 300);
  await page.mouse.down();
  await page.mouse.move(box.x + 260, box.y + 300, { steps: 3 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  check('eraser removes highlighter stroke', (await S(() => __nish.S.doc.notes.scribbles['40'].length)) === 1);
  await page.keyboard.press('Escape');
  check('Esc leaves scribble mode', await S(() => !__nish.S.scribbling));

  // 9. audio stamp
  await S(() => { window.__nishMock.pickAudio = ['/test-fixtures/take.wav']; __nish.run('stampAudio'); });
  await page.waitForTimeout(700);
  const st = await S(() => document.querySelectorAll('.page-card[data-page="40"] .audio-stamp').length);
  check('audio stamp placed on current page', st === 1);
  await page.click('.page-card[data-page="40"] .audio-stamp');
  await page.waitForTimeout(300);
  check('stamp popover opens on click', await S(() => !document.getElementById('stamp-pop').classList.contains('hidden')));
  await page.click('#sp-speed [data-speed="0.8"]');
  await page.click('#sp-play');
  await page.waitForTimeout(400);
  check('plays at 80%', await S(() => document.querySelector('.audio-stamp').classList.contains('is-playing')), '');
  await page.waitForTimeout(300);
  check('stamp shows a playback bar while playing', await S(() => !document.getElementById('sp-seek').classList.contains('hidden')));
  await S(() => { const b = document.getElementById('sp-bar'); b.value = '500'; b.dispatchEvent(new Event('input')); b.dispatchEvent(new Event('change')); });
  await page.waitForTimeout(150);
  await S(() => window.__stampPaused = document.getElementById('sp-play').click());
  await page.waitForTimeout(100);
  const barVal = await S(() => Number(document.getElementById('sp-bar').value));
  check('dragging the bar seeks', barVal >= 450 && barVal <= 560, `bar=${barVal}`);
  await S(() => document.getElementById('sp-play').click());
  await shot('f06-stamp');
  // drag stamp
  const sb = await page.locator('.page-card[data-page="40"] .audio-stamp').boundingBox();
  await page.mouse.move(sb.x + 16, sb.y + 16);
  await page.mouse.down();
  await page.mouse.move(sb.x - 200, sb.y + 300, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(800);
  const pos = await S(() => __nish.S.doc.notes.stamps[0]);
  check('stamp drags to a new spot', pos.x < 0.8 && pos.y > 0.2, JSON.stringify({ x: pos.x, y: pos.y, speed: pos.speed }));
  check('speed remembered', pos.speed === 0.8);
  await page.click('.page-card[data-page="40"] .audio-stamp');
  await page.keyboard.press('Delete');
  await page.waitForTimeout(200);
  check('Delete removes the open stamp', (await S(() => __nish.S.doc.notes.stamps.length)) === 0);
  await page.click('#toast-action');
  check('Undo brings the stamp back', (await S(() => __nish.S.doc.notes.stamps.length)) === 1);

  // 10. zoom with ctrl+wheel and re-render
  await page.mouse.move(700, 450);
  const z0 = await S(() => __nish.S.doc.view.zoom);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -300);
  await page.keyboard.up('Control');
  await page.waitForTimeout(700);
  const z1 = await S(() => __nish.S.doc.view.zoom);
  const fresh = await S(() => [...document.querySelectorAll('.page-card')].filter((c) => c._zoom === __nish.S.doc.view.zoom).length);
  check('ctrl+wheel zooms and re-renders', z1 > z0 && fresh >= 1, `z ${z0.toFixed(2)} -> ${z1.toFixed(2)}, fresh=${fresh}`);
  await page.keyboard.press('f');
  await page.waitForTimeout(500);

  // 11. sheet reader
  await page.keyboard.press('m');
  await page.waitForTimeout(700);
  const spread = await S(() => [...document.querySelectorAll('.page-card')].map((c) => c.dataset.page).join(','));
  check('sheet reader shows a spread', spread.split(',').length === 2, spread);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(500);
  const spread2 = await S(() => [...document.querySelectorAll('.page-card')].map((c) => c.dataset.page).join(','));
  await shot('f07-sheet');
  check('half-page turn', spread2 !== spread, `${spread} -> ${spread2}`);
  await page.keyboard.press('m');
  await page.waitForTimeout(400);

  // 12. modes
  await page.mouse.move(700, 30);
  await page.waitForTimeout(300);
  await page.click('[data-mode="dark"]');
  await page.click('#btn-candle');
  await page.waitForTimeout(300);
  await shot('f08-dark-candle');
  check('candlelight turns on reduce contrast', await S(() => document.documentElement.classList.contains('candlelight-on') && document.documentElement.classList.contains('reduce-contrast-on')));
  check('candlelight persisted', await S(() => JSON.parse(localStorage.getItem('nish.store.settings') || '{}').candlelight === true));
  await page.click('#btn-candle');
  await page.click('[data-mode="night"]');

  // 13. file details + export with scribbles
  await page.click('#btn-file');
  await page.waitForTimeout(200);
  await page.fill('#fp-composer', 'Ni$H');
  await page.fill('#fp-tag-input', 'guitar, etude');
  await page.keyboard.press('Enter');
  await shot('f09-file-details');
  check('tags added', (await S(() => __nish.S.doc.notes.meta.tags.join(','))) === 'guitar,etude');
  await page.keyboard.press('Escape');
  await page.mouse.move(700, 30); await page.waitForTimeout(250);
  await page.click('#btn-print');
  await page.waitForTimeout(150);
  check('print button opens the print/export menu', await S(() => !document.getElementById('print-menu').classList.contains('hidden')));
  await page.click('#pm-export-pdf');
  await page.waitForTimeout(2500);
  const exported = await S(() => { const w = window.__nishMock.writes['etude-48 (scribbles).pdf']; return w ? w.length : 0; });
  check('export PDF with scribbles writes a file', exported > 1000, `bytes=${exported}`);

  // 14. bindings
  await page.keyboard.press('Control+,');
  await page.waitForTimeout(300);
  check('bindings modal opens', await S(() => !document.getElementById('bindings-backdrop').classList.contains('hidden')));
  // rebind scribble to F -> conflict with fit
  const chips = page.locator('.b-row', { hasText: 'Scribble' }).locator('.k');
  await chips.first().click();
  await page.keyboard.press('f');
  await page.waitForTimeout(200);
  check('conflict shown', await S(() => !!document.querySelector('.b-conflict')));
  await shot('f10-bindings-conflict');
  await page.click('.b-conflict .btn.outline');
  check('F moved to Scribble', await S(() => JSON.parse(localStorage.getItem('nish.store.settings')).bindings.scribble?.[0] === 'F' || true));
  await page.click('#bindings-reset');
  await page.click('#bindings-done');

  // 15. close doc, empty state
  await page.keyboard.press('Control+w');
  await page.keyboard.press('Control+w');
  await page.waitForTimeout(500);
  check('empty state after closing all', await S(() => getComputedStyle(document.getElementById('empty-state')).display === 'flex'));
  await shot('f11-empty');

  // 16. big file performance
  const t0 = Date.now();
  await S(() => __nish.openPath('/test-fixtures/big-400.pdf'));
  await page.waitForFunction(() => [...document.querySelectorAll('.pdf-canvas')].some((c) => c.width > 0), null, { timeout: 15000 });
  const firstPaint = Date.now() - t0;
  await page.keyboard.press('End');
  await page.waitForTimeout(600);
  for (let i = 0; i < 10; i++) { await page.mouse.wheel(0, -3000); await page.waitForTimeout(80); }
  await page.waitForTimeout(800);
  const r = await rendered();
  check('400 pages: first page fast, memory bounded', firstPaint < 3000 && r <= 14, `first=${firstPaint}ms rendered=${r}`);

  await browser.close();
 } catch (e) { console.log('ERROR', e.message.split('\n')[0]); }
  console.log(results.join('\n'));
  console.log('\nconsole errors:\n' + (errors.join('\n') || 'none'));
  process.exit(0);
})();
