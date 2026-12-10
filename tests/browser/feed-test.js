require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
const { chromium } = require('playwright');
const url = process.argv[2]; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 }); const p = await ctx.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
  await p.goto(url); await sleep(1500); await p.evaluate(() => window.__kf.solo()); await sleep(300);
  await p.click('canvas', { position: { x: 640, y: 200 } }).catch(() => {});
  const st = async (tag) => { const s = await p.evaluate(() => { const s = window.__kf.state(); return { sc: s.scenes.map((x) => [x.slot, x.kind, x.n, x.seed, x.done]), focus: s.focus, toast: document.getElementById('toast').textContent }; }); console.log(tag, JSON.stringify(s)); return s; };
  const ok = (c, m) => console.log(c ? 'PASS' : 'FAIL', m);
  const type = async (t) => { await p.keyboard.type(t, { delay: 45 }); await sleep(1900); };
  await type('warm light in the garden '); let s = await st('plain');
  await type('i drink tea '); s = await st('tea1');
  ok(s.sc.some((x) => x[1] === 'wave' && x[3] >= 1 && x[2] >= 3), 'a word about tea grows a cup seedling holding the word');
  ok(s.focus === null, 'focus stays on the bouquet');
  await p.screenshot({ path: __dirname + '/shots/f16-seed.png' });
  await type('more tea and a cup of tea '); s = await st('tea4');
  ok(s.sc.some((x) => x[1] === 'wave' && x[3] === 0 && x[2] > 10), 'feeding it roots it and it fills');
  await type('the cat sat '); await type('a bird sang '); s = await st('cat+bird');
  ok(s.sc.filter((x) => x[3] > 0).length === 2, 'two seedlings');
  await type('one star '); s = await st('star');
  ok(s.sc.filter((x) => x[3] > 0).length === 2 && !s.sc.some((x) => x[1] === 'cat'), 'the oldest seedling gives way');
  await p.screenshot({ path: __dirname + '/shots/f16-three.png' });
  await p.evaluate(() => window.__kf.feed && [...'今天喝茶，看書。'].forEach((c) => window.__kf.feed(c))); await sleep(2500); s = await st('zh');
  ok(s.sc.some((x) => x[1] === 'house'), 'Chinese 看書 grows a book');
  const seed = s.sc.find((x) => x[3] > 0); 
  // A fresh seedling is drawn over only part of its box and the table turns, so try a few points inside it.
  if (seed) {
    for (const [fx, fy] of [[.5, .7], [.5, .9], [.35, .7], [.65, .7], [.5, .5], [.5, .3]]) {
      const r = await p.evaluate((slot) => { const x = window.__kf.state().scenes.find((x) => x.slot === slot); return x && x.rect; }, seed[0]);
      if (!r) break;
      await p.mouse.click(r.x + r.w * fx, r.y + r.h * fy); await sleep(400);
      if (await p.evaluate(() => window.__kf.state().focus) === seed[0]) break;
    }
    s = await st('clicked'); ok(s.focus === seed[0] && s.sc.find((x) => x[0] === seed[0])[3] === 0, 'clicking a seedling takes the focus and roots it'); await p.keyboard.press('Escape');
  }
  await sleep(47000); s = await st('after 47 s');
  ok(s.sc.every((x) => x[3] === 0), 'unfed seedlings are gone');
  await p.screenshot({ path: __dirname + '/shots/f16-after.png' });
  const fps = await p.evaluate(() => new Promise((res) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 > 2000) res(n / 2); else requestAnimationFrame(f); }; requestAnimationFrame(f); }));
  console.log('fps', fps, 'errors', JSON.stringify(errs));
  await b.close();
})();
