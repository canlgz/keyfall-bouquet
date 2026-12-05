const { chromium } = require('playwright'); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => { const b = await chromium.launch(); const p = await (await b.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 })).newPage();
  await p.goto(process.argv[2]); await sleep(1500); await p.evaluate(() => window.__kf.solo()); await sleep(300);
  const text = 'the quiet garden keeps a warm light for every tired heart that wanders home at dusk and the river sings softly under the old bridge while swallows turn above the roofs '.repeat(3);
  for (const c of text) await p.evaluate((ch) => window.__kf.feed(ch), c);
  await sleep(9000); await p.screenshot({ path: process.argv[3] });
  console.log(JSON.stringify(await p.evaluate(() => { const s = window.__kf.state(); return { flowers: s.flowers.length, cells: s.bouquetCells, stage: s.stage }; })));
  await b.close(); })();
