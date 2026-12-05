require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
const { chromium } = require('playwright');
const url = process.argv[2]; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 }); const p = await ctx.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
  await p.goto(url); await sleep(1500); await p.evaluate(() => window.__kf.solo()); await sleep(300);
  for (const c of 'warm light in the garden ') { await p.evaluate((ch) => window.__kf.feed(ch), c); }
  await sleep(1500);
  await p.click('#scenery'); await sleep(400);
  const dom = await p.evaluate(() => ({ choices: document.querySelectorAll('#plotChoices button').length, slots: [...document.querySelectorAll('#plotSlots *')].map((e) => [e.tagName, e.className, e.hidden, Math.round(e.getBoundingClientRect().x), Math.round(e.getBoundingClientRect().y), Math.round(e.getBoundingClientRect().width)]).slice(0, 14), title: document.getElementById('plotTitle').textContent }));
  console.log(JSON.stringify(dom));
  await p.click('#plotChoices button >> nth=8'); await sleep(500);
  await p.screenshot({ path: __dirname + '/shots/place-markers.png' });
  const dom2 = await p.evaluate(() => ({ title: document.getElementById('plotTitle').textContent, slots: [...document.querySelectorAll('#plotSlots *')].filter((e) => !e.hidden && e.getBoundingClientRect().width > 0).map((e) => [e.className, Math.round(e.getBoundingClientRect().x + e.getBoundingClientRect().width / 2), Math.round(e.getBoundingClientRect().y + e.getBoundingClientRect().height / 2)]) }));
  console.log(JSON.stringify(dom2));
  const t = dom2.slots.find((s) => /place|slot|marker/i.test(s[0])) || dom2.slots[0];
  if (t) { await p.mouse.click(t[1], t[2]); await sleep(500); }
  let s = await p.evaluate(() => { const s = window.__kf.state(); return { scenes: s.scenes, focus: s.focus, chip: document.getElementById('focusChip').textContent }; });
  console.log('after click', JSON.stringify(s));
  await p.keyboard.type('a cup of warm tea ', { delay: 40 }); await sleep(600);
  s = await p.evaluate(() => { const s = window.__kf.state(); return { scenes: s.scenes.map((x) => [x.slot, x.kind, x.n, x.focus]), focus: s.focus }; });
  console.log('after typing', JSON.stringify(s));
  await p.screenshot({ path: __dirname + '/shots/place-typed.png' });
  await p.keyboard.press('Escape'); await sleep(300);
  console.log('after esc', await p.evaluate(() => window.__kf.state().focus), 'errors', JSON.stringify(errs));
  const fps = await p.evaluate(() => new Promise((res) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 > 2000) res(n / 2); else requestAnimationFrame(f); }; requestAnimationFrame(f); }));
  console.log('fps', fps);
  await b.close();
})();
