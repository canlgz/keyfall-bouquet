require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
const { chromium } = require('playwright'); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => { const b = await chromium.launch(); const errs = [];
  const run = async (text, tag) => { const p = await (await b.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 })).newPage(); p.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
    await p.goto(process.argv[2]); await sleep(1500); await p.evaluate(() => window.__kf.solo()); await sleep(300);
    for (const c of 'the quiet garden keeps a light for every heart at dusk '.repeat(2)) await p.evaluate((ch) => window.__kf.feed(ch), c);
    await sleep(5000);
    for (const c of text) { await p.evaluate((ch) => window.__kf.feed(ch), c); await sleep(40); }
    await sleep(2500); await p.screenshot({ path: __dirname + '/shots/turn-' + tag + '.png' });
    const s = await p.evaluate(() => { const s = window.__kf.state(); return { mood: s.mood, pitch: s.flowers.map((f) => +(f.cupPitch || 0).toFixed(3)).filter((x) => x) }; });
    console.log(tag, JSON.stringify(s)); await p.close(); };
  await run('hate hate hate grief joy joy joy love ', 'dark2bright'); await run('joy joy joy love hate hate hate grief ', 'bright2dark'); await run('calm stone table water chair window ', 'flat');
  const p = await b.newPage(); await p.goto(process.argv[2]); await sleep(1200);
  const phrases = ['I am not only happy', 'I can’t not love you', 'I am not unhappy', 'I am not happy', '我不是不開心', '我不是不愛你', '我不開心', '我不難過', '不安', '我沒有不想你', 'never sad', '我不太開心', '好不好'];
  for (const ph of phrases) console.log(ph, '=>', JSON.stringify(await p.evaluate((x) => { const r = window.__kf.read ? window.__kf.read(x) : window.__kf.sem(x); return r; }, ph)).slice(0, 220));
  console.log('errors', JSON.stringify(errs)); await b.close(); })();
