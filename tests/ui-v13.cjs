// Page number keys, one undo timeline with scribbles, Scribble highlight, Flip page,
// wheel-button autoscroll, metronome input and presets, clock overlay.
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
  await page.mouse.move(700, 500);
  const pg = () => S(() => __nish.S.doc.view.page);

  // number keys
  await page.keyboard.press('5'); await page.waitForTimeout(400);
  check('"5" jumps to page 5', (await pg()) === 5);
  await page.keyboard.press('1'); await page.keyboard.press('2'); await page.waitForTimeout(400);
  check('"1" then "2" quickly jumps to page 12', (await pg()) === 12);
  await page.waitForTimeout(1000);
  await page.keyboard.press('3'); await page.waitForTimeout(400);
  check('after a pause a new number starts over (page 3)', (await pg()) === 3);
  await page.keyboard.press('9'); await page.keyboard.press('9'); await page.waitForTimeout(400);
  check('a number past the last page starts over with the last digit', (await pg()) === 9);
  await page.waitForTimeout(1000);
  await page.keyboard.press('1'); await page.waitForTimeout(1100);

  // Scribble: orange when on; strokes join the undo timeline with view changes
  await S(() => __nish.run('scribble')); await page.waitForTimeout(150);
  check('Scribble button is orange when on', await S(() => { const c = getComputedStyle(document.getElementById('btn-scribble')).backgroundColor; const m = c.match(/\d+/g).map(Number); return m[0] > 200 && m[1] > 90 && m[1] < 170 && m[2] < 80; }), await S(() => getComputedStyle(document.getElementById('btn-scribble')).backgroundColor));
  const card = await page.locator('.page-card').first().boundingBox();
  const stroke = async (dy) => { await page.mouse.move(card.x + 100, card.y + 120 + dy); await page.mouse.down(); await page.mouse.move(card.x + 260, card.y + 160 + dy, { steps: 6 }); await page.mouse.up(); await page.waitForTimeout(80); };
  await stroke(0);
  await S(() => __nish.run('scribble')); await page.waitForTimeout(100);
  await page.keyboard.press('Control+='); await page.waitForTimeout(400); // a view change after the stroke
  await S(() => __nish.run('scribble')); await page.waitForTimeout(100);
  await stroke(60);
  await S(() => __nish.run('scribble')); await page.waitForTimeout(100);
  const strokes = () => S(() => Object.values(__nish.S.doc.notes.scribbles).flat().length);
  const zoom = () => S(() => __nish.S.doc.view.zoom);
  const z1 = await zoom();
  check('two strokes drawn', (await strokes()) === 2);
  await page.mouse.move(700, 500);
  await page.keyboard.press('Control+z'); await page.waitForTimeout(250);
  check('Ctrl+Z (Scribble off) undoes the newest stroke first', (await strokes()) === 1 && (await zoom()) === z1);
  await page.keyboard.press('Control+z'); await page.waitForTimeout(400);
  check('next Ctrl+Z undoes the zoom', (await strokes()) === 1 && (await zoom()) < z1);
  await page.keyboard.press('Control+z'); await page.waitForTimeout(250);
  check('next Ctrl+Z undoes the first stroke', (await strokes()) === 0);
  await page.keyboard.press('Control+y'); await page.waitForTimeout(250);
  check('Ctrl+Y redoes the first stroke', (await strokes()) === 1);
  await page.keyboard.press('Control+y'); await page.waitForTimeout(400);
  check('Ctrl+Y redoes the zoom', (await zoom()) === z1 && (await strokes()) === 1);
  await page.keyboard.press('Control+y'); await page.waitForTimeout(250);
  check('Ctrl+Y redoes the second stroke', (await strokes()) === 2);
  await page.keyboard.press('Control+0'); await page.waitForTimeout(300);

  // Flip page
  await page.keyboard.press('2'); await page.waitForTimeout(1100);
  const c2 = () => S(() => { const c = __nish.getCard(2); return { w: c.offsetWidth, h: c.offsetHeight, fx: c.style.getPropertyValue('--fx'), fy: c.style.getPropertyValue('--fy') }; });
  const before = await c2();
  await page.mouse.move(700, 20); await page.waitForTimeout(400);
  await page.click('#btn-flip'); await page.waitForTimeout(150);
  check('Flip page opens its menu', await S(() => !document.getElementById('flip-menu').classList.contains('hidden')));
  await page.click('#flip-menu [data-flip="right"]'); await page.waitForTimeout(700);
  let after = await c2();
  check('Turn right swaps the page\'s width and height', Math.abs(after.w - before.h) <= 2 && Math.abs(after.h - before.w) <= 2, JSON.stringify([before, after]));
  check('only that page turned', await S(() => { const a = __nish.getCard(1), b = __nish.getCard(2); return a.offsetWidth !== b.offsetWidth; }));
  await page.waitForTimeout(500);
  check('the turned page is drawn turned', await S(() => { const c = __nish.getCard(2).querySelector('.pdf-canvas'); return c.width > c.height; }));
  await page.click('#flip-menu [data-flip="h"]'); await page.waitForTimeout(150);
  await page.click('#flip-menu [data-flip="v"]'); await page.waitForTimeout(150);
  after = await c2();
  check('mirror and upside down apply to the page', after.fx === '-1' && after.fy === '-1');
  check('flips are saved with the file', await S(() => JSON.stringify(__nish.S.doc.notes.flips[2]) === JSON.stringify({ r: 90, x: true, y: true })));
  await page.click('#flip-menu [data-scope="all"]'); await page.click('#flip-menu [data-flip="reset"]'); await page.waitForTimeout(500);
  check('Back to normal on all pages clears every flip', await S(() => Object.keys(__nish.S.doc.notes.flips).length === 0));
  await page.keyboard.press('Escape'); await page.waitForTimeout(100);
  check('Escape closes the Flip menu', await S(() => document.getElementById('flip-menu').classList.contains('hidden')));

  // wheel-button autoscroll
  await page.mouse.move(700, 450);
  const top0 = await S(() => document.getElementById('viewport').scrollTop);
  await page.mouse.down({ button: 'middle' }); await page.mouse.up({ button: 'middle' }); await page.waitForTimeout(100);
  check('a wheel-button click starts autoscroll with a mark', await S(() => document.body.classList.contains('autoscrolling') && !document.getElementById('autoscroll-mark').classList.contains('hidden')));
  await page.mouse.move(700, 650, { steps: 4 }); await page.waitForTimeout(700);
  const top1 = await S(() => document.getElementById('viewport').scrollTop);
  check('moving below the mark scrolls down', top1 > top0 + 50, `${top0} -> ${top1}`);
  await page.mouse.click(700, 650); await page.waitForTimeout(150);
  const top2 = await S(() => document.getElementById('viewport').scrollTop);
  await page.waitForTimeout(300);
  check('the next click stops it', !(await S(() => document.body.classList.contains('autoscrolling'))) && (await S(() => document.getElementById('viewport').scrollTop)) === top2);
  await page.mouse.move(700, 450); await page.mouse.down({ button: 'middle' }); await page.mouse.move(700, 250, { steps: 5 }); await page.waitForTimeout(500);
  const top3 = await S(() => document.getElementById('viewport').scrollTop);
  await page.mouse.up({ button: 'middle' }); await page.waitForTimeout(100);
  check('holding the wheel button and moving up scrolls up, release stops', top3 < top2 && !(await S(() => document.body.classList.contains('autoscrolling'))), `${top2} -> ${top3}`);

  // metronome: typed tempo and time signature, presets, play button
  await page.mouse.move(1100, 700); await page.mouse.move(1350, 860, { steps: 8 }); await page.waitForTimeout(500);
  await page.hover('#metro-play'); await page.waitForTimeout(300);
  check('metronome button shows play when its menu is open', await S(() => getComputedStyle(document.querySelector('#metro-play .icon-play')).display !== 'none'));
  await page.click('#metro-bpm'); await page.keyboard.type('132'); await page.keyboard.press('Enter'); await page.waitForTimeout(100);
  check('typed tempo is used', (await S(() => document.getElementById('metro-bpm').value)) === '132');
  await page.click('#metro-bpm'); await page.keyboard.type('9x9'); await page.keyboard.press('Enter'); await page.waitForTimeout(100);
  check('tempo accepts digits only (99)', (await S(() => document.getElementById('metro-bpm').value)) === '99');
  await page.click('#metro-bpm'); await page.keyboard.type('900'); await page.keyboard.press('Enter'); await page.waitForTimeout(100);
  check('tempo is kept within 20–300', (await S(() => document.getElementById('metro-bpm').value)) === '300');
  await page.click('#metro-sig'); await page.waitForTimeout(150);
  const list = await S(() => [...document.querySelectorAll('#metro-sig-list .mi')].map((m) => m.firstChild.textContent));
  check('time signature list: 4/4, 3/4, 1/4, 6/8, 8/8', list.join() === '4/4,3/4,1/4,6/8,8/8', list.join());
  await page.keyboard.type('5'); await page.keyboard.press('Enter'); await page.waitForTimeout(150);
  check('typing 5 sets 5/4 with five beats', (await S(() => document.getElementById('metro-sig').value)) === '5/4' && (await S(() => document.querySelectorAll('.metro-dot').length)) === 5);
  await page.click('#metro-sig'); await page.keyboard.type('7/8'); await page.keyboard.press('Enter'); await page.waitForTimeout(150);
  await page.click('#metro-sig'); await page.waitForTimeout(150);
  const list2 = await S(() => [...document.querySelectorAll('#metro-sig-list .mi')].map((m) => m.firstChild.textContent));
  check('typed signatures join the list and are remembered', list2.join() === '4/4,3/4,1/4,6/8,8/8,5/4,7/8' && await S(() => __nish.S.settings.metroSigs.join() === '5/4,7/8'), list2.join());
  await page.locator('#metro-sig-list .mi', { hasText: '6/8' }).dispatchEvent('mousedown'); await page.waitForTimeout(150);
  check('picking 6/8 from the list', (await S(() => document.getElementById('metro-sig').value)) === '6/8');
  await page.click('#metro-sig'); await page.keyboard.type('9/5'); await page.keyboard.press('Enter'); await page.waitForTimeout(150);
  check('a signature that makes no sense is refused', (await S(() => document.getElementById('metro-sig').value)) === '6/8');

  // clock overlay
  await page.mouse.move(700, 450);
  await S(() => __nish.run('sidebar')); await page.waitForTimeout(300);
  await page.click('#sb-clock [data-clock="digital"]'); await page.waitForTimeout(200);
  const txt = await S(() => document.querySelector('#clock .clock-face').textContent);
  check('digital clock shows hh:mm', /^\d\d:\d\d$/.test(txt), txt);
  await page.click('#clock-seconds'); await page.waitForTimeout(200);
  check('with seconds shows hh:mm:ss', /^\d\d:\d\d:\d\d$/.test(await S(() => document.querySelector('#clock .clock-face').textContent)));
  await page.click('#sb-clock [data-clock="analog"]'); await page.waitForTimeout(200);
  check('analog clock has hands', await S(() => !!document.querySelector('#clock .clock-face svg .hand.min') && document.querySelector('#clock .hand.sec').style.display !== 'none'));
  await page.mouse.click(900, 600); await page.waitForTimeout(300);
  const box0 = await page.locator('#clock').boundingBox();
  await page.mouse.move(box0.x + box0.width / 2, box0.y + box0.height / 2); await page.waitForTimeout(200);
  const grip = await page.locator('#clock .clock-grip').boundingBox();
  await page.mouse.move(grip.x + 5, grip.y + 8); await page.mouse.down(); await page.mouse.move(grip.x + 5 - 400, grip.y + 8 + 300, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(200);
  const box1 = await page.locator('#clock').boundingBox();
  check('the clock moves by its handle', Math.abs(box1.x - (box0.x - 400)) < 6 && Math.abs(box1.y - (box0.y + 300)) < 6, JSON.stringify([box0, box1]));
  await page.mouse.move(box1.x + box1.width / 2, box1.y + box1.height / 2); await page.waitForTimeout(200);
  const sz = await page.locator('#clock .clock-size').boundingBox();
  await page.mouse.move(sz.x + 8, sz.y + 8); await page.mouse.down(); await page.mouse.move(sz.x + 108, sz.y + 108, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(200);
  const box2 = await page.locator('#clock').boundingBox();
  check('the clock grows from its corner, top-left stays put', box2.width > box1.width * 1.3 && Math.abs(box2.x - box1.x) < 4 && Math.abs(box2.y - box1.y) < 4, JSON.stringify([box1, box2]));
  check('clock settings are remembered', await S(() => { const c = __nish.S.settings.clock; return c.style === 'analog' && c.seconds === true && c.size > 40; }));
  await page.screenshot({ path: 'tests/v13-clock.png' });
  await S(() => __nish.run('sidebar')); await page.waitForTimeout(300);
  await page.click('#sb-clock [data-clock="off"]'); await page.waitForTimeout(150);
  check('Off hides the clock', await S(() => document.getElementById('clock').classList.contains('hidden')));

  out.push(`errors: ${errors.length ? errors.join(' | ') : 'none'}`);
  console.log(out.join('\n'));
  await browser.close();
  } catch (e) { console.log(out.join('\n')); console.log('CRASH', e.message.split('\n')[0]); process.exit(1); }
})();
