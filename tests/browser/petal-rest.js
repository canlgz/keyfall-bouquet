require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
const { chromium } = require('playwright'); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => { const b = await chromium.launch(); const p = await (await b.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 })).newPage();
  const tag = process.argv[3] || 'a'; const errs = []; p.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
  await p.goto(process.argv[2]); await sleep(1500); await p.evaluate(() => window.__kf.solo()); await sleep(300);
  const type = async (s) => { for (const c of s) { await p.evaluate((ch) => window.__kf.feed(ch), c); await sleep(25); } };
  await type('the quiet garden keeps a warm light for every tired heart that wanders home at dusk '.repeat(2));
  await sleep(6000);
  const st = () => p.evaluate(() => { const s = window.__kf.state(); return { wp: s.wordPetals, words: s.petalWords, idle: s.idlePetals, rested: (s.rested || []).length, ages: (s.rested || []).map((r) => +r.age.toFixed(1)).slice(0, 6), mood: s.mood, cells: s.bouquetCells }; });
  for (const [w, t] of [['love ', 'love'], ['grief ', 'grief']]) {
    await type(w);
    for (let i = 0; i < 6; i++) { await sleep(i ? 1100 : 900); await p.screenshot({ path: __dirname + '/shots/' + tag + '-' + t + i + '.png' }); console.log(t, i, JSON.stringify(await st())); }
  }
  await sleep(8000); await p.screenshot({ path: __dirname + '/shots/' + tag + '-rest.png' }); console.log('rest', JSON.stringify(await st()));
  let fps = await p.evaluate(() => new Promise((res) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 > 2000) res(Math.round(n / 2)); else requestAnimationFrame(f); }; requestAnimationFrame(f); }));
  console.log('fps', fps, 'errors', JSON.stringify(errs)); await b.close(); })();
