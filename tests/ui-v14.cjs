// Views (Column, Left to right, One page, Book, Double sheet, Single sheet) and the
// Night / Light / Dark rules for Candlelight and Reduce contrast.
const { chromium } = require('playwright');
const out = []; const check = (n, ok, x = '') => out.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  — ' + x : ''}`);
(async () => { try {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const S = (f, a) => page.evaluate(f, a);
  await page.goto((process.env.NISH_URL || 'http://127.0.0.1:8123/src/index.html') + '?open=/test-fixtures/etude-48.pdf');
  await page.waitForFunction(() => [...document.querySelectorAll('.pdf-canvas')].some((c) => c.width > 0));
  await page.waitForTimeout(400);
  const shown = () => S(() => [...document.querySelectorAll('.page-card')].map((c) => c.dataset.page + (c.classList.contains('half-top') ? 't' : c.classList.contains('half-bottom') ? 'b' : '')).join(','));
  const turn = async (k = 'ArrowRight') => { await page.keyboard.press(k); await page.waitForTimeout(250); return shown(); };
  const pick = async (v) => {
    await page.mouse.move(700, 20); await page.waitForTimeout(350);
    await page.click('#btn-sheet'); await page.waitForTimeout(150);
    await page.click(`#view-menu [data-view="${v}"]`); await page.waitForTimeout(600);
    await page.mouse.move(700, 500); await page.waitForTimeout(100);
  };

  await page.mouse.move(700, 20); await page.waitForTimeout(350);
  await page.click('#btn-sheet'); await page.waitForTimeout(150);
  const items = await S(() => [...document.querySelectorAll('#view-menu [data-view]')].map((b) => b.dataset.view).join());
  check('View menu lists six views', items === 'column,row,single,book,double,half', items);
  await page.keyboard.press('Escape');

  // Left to right: all pages in one row, scrolling sideways
  await pick('row');
  check('Left to right puts every page on one row', await S(() => { const c = [...document.querySelectorAll('.page-card')]; return c.length === 48 && c[1].getBoundingClientRect().top === c[0].getBoundingClientRect().top && c[1].getBoundingClientRect().left > c[0].getBoundingClientRect().right; }));
  check('header shows the view name', (await S(() => document.getElementById('view-name').textContent)) === 'Left to right');
  await page.keyboard.press('PageDown'); await page.waitForTimeout(400);
  check('Page Down moves to the next page sideways', (await S(() => __nish.S.doc.view.page)) === 2 && (await S(() => document.getElementById('viewport').scrollLeft)) > 300);
  await page.keyboard.press('7'); await page.waitForTimeout(500);
  check('number keys work in Left to right', (await S(() => __nish.S.doc.view.page)) === 7);

  // One page
  await pick('single');
  check('One page shows only the current page', (await shown()) === '7', await shown());
  check('…and turns one page at a time', (await turn()) === '8' && (await turn('ArrowLeft')) === '7');

  // Book: 1+2, 3+4
  await page.keyboard.press('1'); await page.waitForTimeout(1000);
  await pick('book');
  let seq = [await shown()];
  for (let i = 0; i < 2; i++) seq.push(await turn());
  check('Book: 1+2, 3+4, 5+6', seq.join(' | ') === '1,2 | 3,4 | 5,6', seq.join(' | '));

  // Double sheet: 1+2, 3+2, 3+4, 5+4, 5+6
  await page.keyboard.press('1'); await page.waitForTimeout(1000);
  await pick('double');
  seq = [await shown()];
  for (let i = 0; i < 4; i++) seq.push(await turn());
  check('Double sheet: 1+2, 3+2, 3+4, 5+4, 5+6', seq.join(' | ') === '1,2 | 3,2 | 3,4 | 5,4 | 5,6', seq.join(' | '));

  // Single sheet: 1, top of 2 over bottom of 1, 2, top of 3 over bottom of 2, 3
  await page.keyboard.press('1'); await page.waitForTimeout(1000);
  await pick('half');
  seq = [await shown()];
  for (let i = 0; i < 4; i++) seq.push(await turn());
  check('Single sheet: 1, 2-top over 1-bottom, 2, 3-top over 2-bottom, 3', seq.join(' | ') === '1 | 1b,2t | 2 | 2b,3t | 3', seq.join(' | '));
  await turn('ArrowLeft');
  await page.waitForTimeout(500);
  const halves = await S(() => { const b = document.querySelector('.page-card.half-bottom').getBoundingClientRect(), t = document.querySelector('.page-card.half-top').getBoundingClientRect(); return { same: Math.abs(b.top - t.top) < 1 && Math.abs(b.left - t.left) < 1, topClip: getComputedStyle(document.querySelector('.half-top')).clipPath, botClip: getComputedStyle(document.querySelector('.half-bottom')).clipPath }; });
  check('the half turn stacks the two pages: top half of the next, bottom half of the current', halves.same && halves.topClip.includes('50%') && halves.botClip.includes('50%'), JSON.stringify(halves));
  check('page label shows the half turn', (await S(() => document.getElementById('page-pill').textContent)).startsWith('2½ · 3'), await S(() => document.getElementById('page-pill').textContent));
  await page.screenshot({ path: 'tests/v14-half.png' });
  // undo returns to the previous view
  await pick('column');
  check('Column scrolls through every page again', (await S(() => document.querySelectorAll('.page-card').length)) === 48);
  await page.keyboard.press('Control+z'); await page.waitForTimeout(500);
  check('Ctrl+Z goes back to the previous view', (await S(() => __nish.S.doc.view.layout)) === 'half');
  await page.keyboard.press('m'); await page.waitForTimeout(500);
  check('M goes to Column from a page-turning view', (await S(() => __nish.S.doc.view.layout)) === 'column');
  await page.keyboard.press('m'); await page.waitForTimeout(500);
  check('…and M goes back to the last page-turning view', (await S(() => __nish.S.doc.view.layout)) === 'half');
  await page.keyboard.press('m'); await page.waitForTimeout(400);

  // Night / Light / Dark with Candlelight and Reduce contrast
  const lights = () => S(() => [__nish.S.candlelight, __nish.S.reduceContrast].join());
  const saved = () => S(() => { const s = JSON.parse(localStorage.getItem('nish.store.settings') || '{}'); return [!!s.candlelight, !!s.reduceContrast].join(); });
  await page.mouse.move(700, 20); await page.waitForTimeout(350);
  await page.click('[data-mode="night"]'); await page.waitForTimeout(600);
  await page.click('#btn-candle'); await page.waitForTimeout(600);
  check('candlelight brings reduced contrast', (await lights()) === 'true,true');
  check('only candlelight is remembered (you switched it; contrast came with it)', (await saved()) === 'true,false', await saved());
  await page.click('[data-mode="night"]'); await page.waitForTimeout(600);
  check('clicking Night again turns both off', (await lights()) === 'false,false' && (await saved()) === 'false,false');
  await page.click('#btn-contrast'); await page.waitForTimeout(500);
  check('Reduce contrast switched by hand is remembered', (await saved()) === 'false,true');
  await page.click('[data-mode="light"]'); await page.waitForTimeout(600);
  check('switching to Light turns them off', (await lights()) === 'false,false' && (await saved()) === 'false,false');
  await page.click('#btn-candle'); await page.waitForTimeout(600);
  await page.click('[data-mode="dark"]'); await page.waitForTimeout(600);
  check('switching to Dark turns them off', (await lights()) === 'false,false');
  await page.click('#btn-candle'); await page.waitForTimeout(600);
  await page.click('[data-mode="dark"]'); await page.waitForTimeout(600);
  check('clicking Dark again keeps candlelight on', (await lights()) === 'true,true');

  out.push(`errors: ${errors.length ? errors.join(' | ') : 'none'}`);
  console.log(out.join('\n'));
  await browser.close();
  } catch (e) { console.log(out.join('\n')); console.log('CRASH', e.message.split('\n')[0]); process.exit(1); }
})();
