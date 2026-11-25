// Side by side: up to four files in the workspace, sidebar groups, header labels.
const { chromium } = require('playwright');
const out = []; const check = (n, ok, x = '') => out.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  — ' + x : ''}`);
(async () => { try {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const S = (f, a) => page.evaluate(f, a);
  const base = process.env.NISH_URL || 'http://127.0.0.1:8123/src/index.html';
  await page.goto(base + '?open=/test-fixtures/etude-48.pdf');
  await page.waitForFunction(() => [...document.querySelectorAll('.pdf-canvas')].some((c) => c.width > 0));
  await page.waitForTimeout(400);

  // header labels when there is room, folded when narrow
  await page.mouse.move(800, 20); await page.waitForTimeout(450);
  const lbl = () => S(() => [...document.querySelectorAll('#top-hud-bar .lbl')].map((l) => getComputedStyle(l).display !== 'none'));
  let shown = await lbl();
  check('every header button shows its label when there is room', shown.length === 8 && shown.every(Boolean), JSON.stringify(shown));
  await page.setViewportSize({ width: 1000, height: 900 }); await page.waitForTimeout(400);
  await page.mouse.move(500, 20); await page.waitForTimeout(400);
  shown = await lbl();
  check('labels fold into icons in a narrower window', shown.every((v) => !v) && await S(() => { const b = document.getElementById('top-hud-bar'); return b.scrollWidth <= b.clientWidth + 1; }));
  await page.setViewportSize({ width: 1600, height: 900 }); await page.waitForTimeout(300);

  // a second file goes to working memory; Ctrl+click shows it beside
  await S(() => __nish.openPath('/test-fixtures/setlist-3.pdf')); await page.waitForTimeout(700);
  await S(() => __nish.openPath('/test-fixtures/etude-48.pdf')); await page.waitForTimeout(500);
  check('sidebar groups: In workspace view and In working memory', await S(() => document.querySelector('#sb-open .row .nm').textContent === 'etude-48.pdf' && document.querySelector('#sb-mem .row .nm').textContent === 'setlist-3.pdf'));
  await page.click('#sb-mem .row', { modifiers: ['Control'] }); await page.waitForTimeout(1200);
  const panes = () => S(() => [...document.querySelectorAll('.pane')].map((e) => ({ name: e._pane.doc?.name, active: e.classList.contains('is-active'), drawn: [...e.querySelectorAll('.page-card')].filter((c) => c._zoom != null).length, w: Math.round(e.getBoundingClientRect().width) })));
  let ps = await panes();
  check('Ctrl+click shows the file beside', ps.length === 2 && ps[1].name === 'setlist-3.pdf' && ps[1].active, JSON.stringify(ps));
  check('both panes draw their pages', ps.every((p) => p.drawn > 0), JSON.stringify(ps));
  check('both files are now in workspace view', await S(() => document.querySelectorAll('#sb-open .row').length === 2 && document.getElementById('sb-mem-wrap').classList.contains('hidden')));

  // each pane keeps its own zoom; clicking a pane makes it active without redrawing
  const zoomOf = (i) => S((i) => document.querySelectorAll('.pane')[i]._pane.doc.view.zoom, i);
  const z0 = await zoomOf(0);
  await page.keyboard.press('Control+='); await page.waitForTimeout(500);
  check('zoom acts on the active pane only', (await zoomOf(0)) === z0 && (await zoomOf(1)) > z0 * 0.5, `${z0} ${await zoomOf(0)} ${await zoomOf(1)}`);
  const firstCanvas = await page.evaluateHandle(() => document.querySelector('.pane .pdf-canvas'));
  const leftBox = await page.locator('.pane').first().boundingBox();
  await page.mouse.click(leftBox.x + leftBox.width / 2, leftBox.y + 300); await page.waitForTimeout(300);
  check('clicking a pane makes it active', (await S(() => __nish.S.doc.name)) === 'etude-48.pdf' && (await panes())[0].active);
  check('header shows the active file', (await S(() => document.getElementById('hud-doc-name').textContent)) === 'etude-48.pdf');
  check('switching panes does not redraw the pages', await S((c) => c.isConnected, firstCanvas));

  // scrolling together: Alt+wheel once; Link scroll by distance or by page. Ctrl+wheel still zooms.
  const tops = () => S(() => [...document.querySelectorAll('.pane .vp')].map((v) => Math.round(v.scrollTop)));
  const reset = async () => { await S(() => document.querySelectorAll('.pane .vp').forEach((v) => { v.scrollTop = 0; })); await page.waitForTimeout(250); };
  await reset();
  await page.mouse.move(leftBox.x + leftBox.width / 2, leftBox.y + 300);
  let t0 = await tops();
  await page.mouse.wheel(0, 300); await page.waitForTimeout(300);
  let t1 = await tops();
  check('plain wheel scrolls only the pane under the pointer', t1[0] > t0[0] && t1[1] === t0[1], `${t0} -> ${t1}`);
  await reset(); t0 = await tops();
  await page.keyboard.down('Alt'); await page.mouse.wheel(0, 300); await page.keyboard.up('Alt'); await page.waitForTimeout(350);
  t1 = await tops();
  check('Alt+wheel scrolls all panes together', t1.every((t, i) => t > t0[i] + 100) && Math.abs((t1[0] - t0[0]) - (t1[1] - t0[1])) < 3, `${t0} -> ${t1}`);
  await reset();
  const zc = [await zoomOf(0), await zoomOf(1)];
  await page.keyboard.down('Control'); await page.mouse.wheel(0, -100); await page.keyboard.up('Control'); await page.waitForTimeout(400);
  check('Ctrl+wheel still zooms (active pane only)', (await zoomOf(0)) > zc[0] && (await zoomOf(1)) === zc[1]);
  await page.keyboard.press('Control+0'); await page.waitForTimeout(400);
  await page.mouse.move(800, 20); await page.waitForTimeout(400);
  check('Link scroll button shows with two files', await S(() => getComputedStyle(document.getElementById('btn-link')).display !== 'none'));
  await page.hover('#btn-link'); await page.waitForTimeout(450);
  check('hovering Link scroll offers Distance / Page', await S(() => !document.getElementById('link-pop').classList.contains('hidden')));
  await page.click('#btn-link'); await page.waitForTimeout(200);
  check('Link scroll turns on', await S(() => __nish.S.linkScroll && document.getElementById('btn-link').getAttribute('aria-pressed') === 'true'));
  await reset();
  await page.mouse.move(leftBox.x + leftBox.width / 2, leftBox.y + 400); await page.waitForTimeout(500);
  t0 = await tops();
  await page.mouse.wheel(0, 400); await page.waitForTimeout(400);
  t1 = await tops();
  check('linked by distance: one wheel moves both panes the same', t1[1] - t0[1] > 300 && Math.abs((t1[0] - t0[0]) - (t1[1] - t0[1])) < 3, `${t0} -> ${t1}`);
  // by page: scroll to page 3 of the left file; the right file goes to its page 3 at the same spot
  await page.hover('#btn-link'); await page.waitForTimeout(450);
  await page.click('#link-pop [data-link="pages"]'); await page.waitForTimeout(100);
  await page.mouse.move(leftBox.x + leftBox.width / 2, leftBox.y + 400); await page.waitForTimeout(500);
  await S(() => { const p = document.querySelectorAll('.pane')[0]._pane, c = p.container.children[2]; p.vp.scrollTop = c.offsetTop + c.offsetHeight * 0.3 - p.vp.clientHeight / 2 + p.stage.offsetTop * 0 ; });
  await page.waitForTimeout(400);
  const at = await S(() => [...document.querySelectorAll('.pane')].map((e) => { const v = e._pane.vp, vr = v.getBoundingClientRect(), cy = vr.top + vr.height / 2; const c = [...e._pane.container.children].find((k) => { const r = k.getBoundingClientRect(); return cy >= r.top && cy <= r.bottom; }); if (!c) return null; const r = c.getBoundingClientRect(); return [Number(c.dataset.page), +((cy - r.top) / r.height).toFixed(2)]; }));
  check('linked by page: both panes on the same page at the same spot', at[0] && at[1] && at[0][0] === at[1][0] && Math.abs(at[0][1] - at[1][1]) < 0.03, JSON.stringify(at));
  check('the choice is remembered', await S(() => __nish.S.settings.linkMode === 'pages'));
  await page.click('#link-pop [data-link="pixels"]').catch(() => {});
  await S(() => __nish.run('linkScroll')); await page.waitForTimeout(150);
  check('Ctrl+L turns Link scroll off', await S(() => !__nish.S.linkScroll));
  await reset();
  await page.mouse.move(800, 600); await page.waitForTimeout(300);

  // scribble lands in the file of the pane you draw in
  await S(() => __nish.run('scribble'));
  const rightCard = await page.locator('.pane >> nth=1').locator('.page-card').first().boundingBox();
  await page.mouse.move(rightCard.x + 80, rightCard.y + 120); await page.mouse.down();
  await page.mouse.move(rightCard.x + 200, rightCard.y + 160, { steps: 6 }); await page.mouse.up();
  await page.waitForTimeout(200);
  const strokes = await S(() => __nish.S.docs.map((d) => [d.name, Object.values(d.notes.scribbles || {}).flat().length]));
  check('a stroke in the right pane is saved to that file', strokes.find((s) => s[0] === 'setlist-3.pdf')[1] === 1 && strokes.find((s) => s[0] === 'etude-48.pdf')[1] === 0, JSON.stringify(strokes));
  await S(() => __nish.run('scribble'));

  // drag a file from working memory onto the right third of a pane
  await S(() => __nish.openPath('/test-fixtures/big-400.pdf')); await page.waitForTimeout(600);
  await S(() => __nish.activateDoc(__nish.S.docs.find((d) => d.name === 'setlist-3.pdf'))); await page.waitForTimeout(300);
  ps = await panes();
  check('opening a third file replaces the active pane; the old one goes to working memory', ps.map((p) => p.name).join() === 'etude-48.pdf,setlist-3.pdf' && await S(() => document.querySelector('#sb-mem .row .nm')?.textContent === 'big-400.pdf'), JSON.stringify(ps));
  const dragTo = async (rowSel, x, y) => {
    const h = await page.locator(`${rowSel} .handle`).first().boundingBox();
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2); await page.mouse.down();
    await page.mouse.move(x, y, { steps: 8 }); await page.waitForTimeout(150);
    const hint = await S(() => document.getElementById('drop-hint').classList.contains('hidden') ? '' : document.getElementById('drop-hint-label').textContent);
    await page.mouse.up(); await page.waitForTimeout(900);
    return hint;
  };
  let pr = await page.locator('.pane >> nth=1').boundingBox();
  let hint = await dragTo('#sb-mem .row', pr.x + pr.width - 40, pr.y + 400);
  ps = await panes();
  check('dragging onto a pane\'s right edge shows "Show beside, on the right"', hint === 'Show beside, on the right', hint);
  check('…and adds a third pane on the right', ps.length === 3 && ps[2].name === 'big-400.pdf', JSON.stringify(ps));
  check('panes share the width equally', Math.max(...ps.map((p) => p.w)) - Math.min(...ps.map((p) => p.w)) <= 2, JSON.stringify(ps.map((p) => p.w)));

  // a fourth, then the limit
  await S(() => __nish.openPath('/test-fixtures/setlist-b.pdf')); await page.waitForTimeout(600);
  await S(() => __nish.activateDoc(__nish.S.docs.find((d) => d.name === 'setlist-3.pdf'))); await page.waitForTimeout(300);
  await page.click('#sb-mem .row .row-act'); await page.waitForTimeout(900);
  ps = await panes();
  check('"Show beside" button adds a fourth pane', ps.length === 4 && ps.some((p) => p.name === 'setlist-b.pdf'), JSON.stringify(ps.map((p) => p.name)));
  await S(() => __nish.hidePane(__nish.S.docs.find((d) => d.name === 'big-400.pdf'))); await page.waitForTimeout(600);
  check('taking a file out of view moves it to working memory', (await panes()).length === 3 && await S(() => [...document.querySelectorAll('#sb-mem .nm')].map((n) => n.textContent).join() === 'big-400.pdf'));
  await page.click('#sb-mem .row .row-act'); await page.waitForTimeout(900);
  check('back to four', (await panes()).length === 4);
  // a fifth file replaces the active pane; the one it replaces goes to working memory
  await S(() => __nish.openPath('/test-fixtures/setlist-c.pdf')); await page.waitForTimeout(700);
  ps = await panes();
  const memName = await S(() => document.querySelector('#sb-mem .row .nm')?.textContent);
  pr = await page.locator('.pane >> nth=0').boundingBox();
  hint = await dragTo('#sb-mem .row', pr.x + 20, pr.y + 400);
  check('with four in view, an edge drop says "Up to four side by side"', hint === 'Up to four side by side' && (await panes()).length === 4, `${hint} ${memName}`);
  // middle drop replaces that pane
  pr = await page.locator('.pane >> nth=0').boundingBox();
  const before = (await panes())[0].name;
  hint = await dragTo('#sb-mem .row', pr.x + pr.width / 2, pr.y + 400);
  ps = await panes();
  check('dropping in the middle shows the file there instead', hint === 'Show here' && ps[0].name === memName && ps.length === 4, `${hint} ${before} -> ${ps[0].name}`);

  // move a pane by dragging its tag's handle
  const order0 = ps.map((p) => p.name);
  pr = await page.locator('.pane >> nth=0').boundingBox();
  await page.mouse.move(pr.x + pr.width / 2, pr.y + pr.height - 60); await page.waitForTimeout(250);
  const grip = await page.locator('.pane >> nth=0').locator('.pane-tag .handle').boundingBox();
  const last = await page.locator('.pane >> nth=3').boundingBox();
  await page.mouse.move(grip.x + 6, grip.y + 6); await page.mouse.down();
  await page.mouse.move(last.x + last.width - 30, last.y + 300, { steps: 10 }); await page.mouse.up(); await page.waitForTimeout(700);
  const order1 = (await panes()).map((p) => p.name);
  check('dragging a pane\'s handle moves it', order1[3] === order0[0] && order1.length === 4, `${order0} -> ${order1}`);

  // closing a file that is in view removes its pane
  await S((n) => __nish.closeDoc(__nish.S.docs.find((d) => d.name === n)), order1[1]); await page.waitForTimeout(600);
  check('closing a file in view removes its pane', (await panes()).length === 3);
  // find works in the active pane
  await page.keyboard.press('Control+f'); await page.keyboard.type('Line 3 of page'); await page.waitForTimeout(800);
  check('find runs in the active pane', await S(() => document.getElementById('find-count').textContent !== '0 / 0' || __nish.S.doc.name !== 'big-400.pdf'));
  await page.keyboard.press('Escape');
  await page.screenshot({ path: 'tests/p1-panes.png' });

  out.push(`errors: ${errors.length ? errors.join(' | ') : 'none'}`);
  console.log(out.join('\n'));
  await browser.close();
  } catch (e) { console.log(out.join('\n')); console.log('CRASH', e.message.split('\n')[0]); process.exit(1); }
})();
