// Text selection: dragging over words selects them; dragging on empty desk still pans.
const { chromium } = require('playwright');
const out = []; const check = (n, ok, x = '') => out.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  — ' + x : ''}`);
(async () => { try {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const S = (f, a) => page.evaluate(f, a);
  await page.goto((process.env.NISH_URL || 'http://127.0.0.1:8123/src/index.html') + '?open=/test-fixtures/etude-48.pdf');
  await page.waitForFunction(() => document.querySelectorAll('.textLayer span').length > 3);
  await page.waitForTimeout(500);
  // two neighbouring text spans on the first page
  const box = await S(() => {
    const sp = [...document.querySelectorAll('.page-card[data-page="1"] .textLayer span:not(.markedContent)')].filter((s) => s.textContent.trim());
    const a = sp[0].getBoundingClientRect(), b = sp[1].getBoundingClientRect();
    return { ax: a.left + 2, ay: a.top + a.height / 2, bx: b.right - 2, by: b.top + b.height / 2 };
  });
  const st0 = await S(() => document.getElementById('viewport').scrollTop);
  await page.mouse.move(box.ax, box.ay); await page.mouse.down();
  await page.mouse.move(box.bx, box.by, { steps: 8 }); await page.mouse.up();
  const sel = await S(() => window.getSelection().toString());
  check('dragging over text selects it', sel.trim().length > 0, JSON.stringify(sel.slice(0, 40)));
  check('the page did not scroll', (await S(() => document.getElementById('viewport').scrollTop)) === st0);
  await page.mouse.move(40, 600); await page.mouse.down(); await page.mouse.move(40, 450, { steps: 6 }); await page.mouse.up();
  check('dragging on empty desk still pans', (await S(() => document.getElementById('viewport').scrollTop)) !== st0);
  check('no page errors', errors.length === 0, errors.join('|'));
  await browser.close();
} catch (e) { out.push('ERROR ' + e.message); } console.log(out.join('\n')); })();
