require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
const { chromium } = require('playwright'); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => { const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 1 }); const p = await ctx.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
  await p.goto(process.argv[2]); await sleep(1500); await p.evaluate(() => window.__kf.solo()); await sleep(300);
  for (const c of 'warm light in the garden and a quiet morning ') await p.evaluate((ch) => window.__kf.feed(ch), c); await sleep(1500);
  for (const c of '恨透了') await p.evaluate((ch) => window.__kf.feed(ch), c); await sleep(1500);
  for (let i = 1; i <= 9; i++) {
    await p.evaluate(() => window.__kf.tap(0.3)); await sleep(700);
    const h = await p.evaluate(() => (window.__kf.state().heavy || []).find((x) => x.word === '恨'));
    console.log(i, h ? JSON.stringify([+h.weight.toFixed(2), +h.sag.toFixed(0), +h.drop.toFixed(0), h.falling]) : null);
    if ([1, 4, 7].includes(i)) await p.screenshot({ path: __dirname + '/shots/hv-' + i + '.png' });
    if (h && h.falling) for (let k = 0; k < 3; k++) { await sleep(110); await p.screenshot({ path: __dirname + '/shots/hv-f' + k + '.png' }); }
  }
  console.log('errors', JSON.stringify(errs)); await b.close(); })();
