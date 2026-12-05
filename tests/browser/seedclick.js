const { chromium } = require('playwright'); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => { const b = await chromium.launch(); const p = await (await b.newContext({ viewport: { width: 1280, height: 760 } })).newPage();
  await p.goto(process.argv[2]); await sleep(1500); await p.evaluate(() => window.__kf.solo()); await sleep(300);
  let pass = 0;
  for (let n = 0; n < 6; n++) {
    await p.evaluate(() => { for (const s of window.__kf.state().scenes) window.__kf.unscene(s.slot); });
    for (const c of ['a cat ', 'one star ', 'a bird ', 'the book ', 'a candle ', 'the cat '][n]) await p.evaluate((ch) => window.__kf.feed(ch), c);
    await sleep(2600 + 700 * n);
    const s = await p.evaluate(() => window.__kf.state().scenes.find((x) => x.seed > 0));
    if (!s) { console.log(n, 'no seed'); continue; }
    await p.mouse.click(s.rect.x + s.rect.w / 2, s.rect.y + s.rect.h * .6); await sleep(400);
    const a = await p.evaluate(() => { const s = window.__kf.state(); return [s.focus, s.pointerPhrase]; });
    console.log(n, s.kind, 'slot', s.slot, 'rect', Math.round(s.rect.x), Math.round(s.rect.y), Math.round(s.rect.w), Math.round(s.rect.h), 'focus after click', a[0]); if (a[0] === s.slot) pass++;
    await p.keyboard.press('Escape'); await sleep(200);
  }
  console.log('seed clicks that took the focus:', pass, 'of 6'); await b.close(); })();
