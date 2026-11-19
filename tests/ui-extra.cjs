const { chromium } = require('playwright');
const out = []; const check = (n, ok, x='') => out.push(`${ok?'PASS':'FAIL'}  ${n}${x?'  — '+x:''}`);
(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, permissions: ['clipboard-read','clipboard-write'] });
  const page = await ctx.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type()==='error') errors.push(m.text()); });
  const S = (f) => page.evaluate(f);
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
  check('dark mode inverts pages', await S(() => getComputedStyle(document.querySelector('.pdf-dark-layer')).filter.includes('invert')));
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
  console.log(out.join('\n')); console.log('errors:', errors.join('\n') || 'none');
  await browser.close();
})();
