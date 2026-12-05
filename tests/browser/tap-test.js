require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
const { chromium } = require('playwright'); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => { const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1280, height: 760 } }); const p = await ctx.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
  await p.goto(process.argv[2]); await sleep(1500); await p.evaluate(() => window.__kf.solo()); await sleep(300);
  const st = () => p.evaluate(() => { const s = window.__kf.state(); return { phrase: s.pointerPhrase, typed: s.typed, tags: s.tags, heavy: s.heavy, hint: [...document.querySelectorAll('*')].filter((e) => e.children.length === 0 && /恨透了|not happy/.test(e.textContent || '') && e.offsetParent).map((e) => e.id || e.className).slice(0, 3) }; });
  console.log('fresh', JSON.stringify(await st()));
  await p.mouse.click(300, 250); await sleep(900); console.log('tap before typing', JSON.stringify(await st()));
  for (const c of '恨透了') await p.evaluate((ch) => window.__kf.feed(ch), c); await sleep(1800);
  console.log('typed 恨透了', JSON.stringify(await st()));
  const t0 = (await st()).typed;
  for (let i = 0; i < 6; i++) { await p.mouse.click(60 + 20 * i, 300); await sleep(650); }
  await sleep(1500); const s = await st(); console.log('after 6 real clicks', JSON.stringify(s), 'glyphs added', s.typed - t0);
  await p.screenshot({ path: __dirname + '/shots/tap-a.png' });
  for (const c of 'i am not happy ') await p.evaluate((ch) => window.__kf.feed(ch), c); await sleep(1800);
  console.log('typed not happy', JSON.stringify((await st()).phrase));
  console.log('errors', JSON.stringify(errs)); await b.close(); })();
