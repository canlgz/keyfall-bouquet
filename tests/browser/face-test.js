require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
// 花靈: the face that circles the bouquet. It wakes with the first key, wears the season, answers a sentence,
// goes round behind the bouquet, dozes, stays inside a phone's canvas, holds still with reduced motion,
// and is never drawn in a room.
// usage: node face-test.js <baseUrl>
const { chromium } = require('playwright');
const base = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = __dirname + '/shots/';
let fails = 0;
const ok = (cond, label, extra) => { console.log((cond ? 'PASS ' : 'FAIL ') + label + (extra !== undefined ? ' | ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : '')); if (!cond) fails++; };
const face = (p) => p.evaluate(() => window.__kf.life.state().face);
// Is there ink round the face? Counts bright pixels of the main canvas in a box about it.
const inked = (p) => p.evaluate(() => {
  const f = window.__kf.life.state().face, v = document.getElementById('view'), k = v.width / innerWidth, r = f.size * 1.2;
  const d = v.getContext('2d').getImageData(Math.max(0, (f.x - r) * k), Math.max(0, (f.y - r) * k), 2 * r * k, 2 * r * k).data;
  let lit = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 240) lit++;
  return lit;
});
const front = async (p, tries = 120) => { for (let i = 0; i < tries; i++) { const f = await face(p); if (f.depth > .55) return f; await sleep(80); } return face(p); };
const shot = async (p, name) => {
  const f = await face(p), r = Math.round(f.size * 2.4), vp = p.viewportSize();
  const x = Math.max(0, Math.min(vp.width - 2 * r, Math.round(f.x - r))), y = Math.max(0, Math.min(vp.height - 2 * r, Math.round(f.y - r)));
  await p.screenshot({ path: out + 'face-' + name + '.png', clip: { x, y, width: 2 * r, height: 2 * r } });
  await p.screenshot({ path: out + 'face-' + name + '-scene.png' });
};
(async () => {
  const b = await chromium.launch();
  const errs = [];
  const open = async (ctx) => {
    const p = await ctx.newPage();
    p.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 200)));
    p.on('pageerror', (e) => errs.push('PAGEERR ' + String(e).slice(0, 300)));
    await p.goto(base); await sleep(1600);
    await p.evaluate(() => { localStorage.removeItem('keyfall.face'); window.__kf.solo(); window.__kf.reset(7); }); await sleep(400);
    return p;
  };
  const write = (p, text, seconds) => p.evaluate(([t, s]) => { window.__kf.feed(t); window.__kf.advance(s); }, [text, seconds]);

  { const ctx = await b.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 });
    const p = await open(ctx);
    ok((await face(p)).shown === false, 'no face before the first key');
    await write(p, 'a', .5); await sleep(300);
    let f = await front(p);
    ok(f.shown && f.key === 'biome:breeze', 'the first key wakes a face of the breeze', f.text);
    ok(await inked(p) > 40, 'and it is drawn', await inked(p));
    await shot(p, 'breeze');
    // warm: an answer, then the season
    await write(p, 'the sun is warm and bright. we laugh and dance with joy. ', .3); await sleep(150);
    f = await face(p);
    ok(f.key.startsWith('react:'), 'a sentence is answered', f.key + ' ' + f.text);
    await write(p, '', 3.5); f = await front(p);
    ok(f.key.startsWith('biome:') && /spring|blaze|star|dawn|mist/.test(f.key), 'a warm season', f.key + ' ' + f.text);
    await shot(p, 'warm');
    // it goes round
    const a = await face(p); await sleep(1500); const z = await face(p);
    ok(Math.hypot(a.x - z.x, a.y - z.y) > 4, 'it drifts as the bouquet turns', [a.x, a.y, z.x, z.y]);
    // cold
    await p.evaluate(() => window.__kf.reset(7)); await write(p, 'a', .5);
    for (const line of ['i cry in grief. ', 'i am sad and alone. ', 'the tears fall like rain. ', 'i miss you and i cry. ']) await write(p, line, 3.2);
    f = await front(p);
    ok(/^biome:(rain|autumn|frost|dusk|thorn|storm)$/.test(f.key), 'a cold season', f.key + ' ' + f.text);
    await shot(p, 'cold');
    // storm
    await p.evaluate(() => window.__kf.reset(7)); await write(p, 'a', .5);
    for (const line of ['i hate this! ', 'i am so angry and furious! ', 'rage and fear and panic! ']) await write(p, line, 2.6);
    f = await front(p);
    await shot(p, 'storm');
    ok(f.shown, 'a tense face', f.key + ' ' + f.text);
    // asleep
    for (let i = 0; i < 9; i++) await write(p, '', 8);
    f = await front(p);
    ok(f.key === 'asleep', 'it dozes', f.key + ' ' + f.text);
    await shot(p, 'asleep');
    // weeds
    await p.evaluate(() => window.__kf.reset(7)); await write(p, 'a', .5);
    for (let i = 0; i < 3; i++) await write(p, 'asdf jkl; qwer uiop zxcv bnm ', .4);
    await write(p, '', 1.5); f = await front(p);
    ok(f.key === 'biome:weeds', 'lost in the weeds', f.key + ' ' + f.text);
    await shot(p, 'weeds');
    // the switch
    await p.evaluate(() => window.__kf.life.set('face', false)); await sleep(200);
    ok((await face(p)).shown === false && await p.evaluate(() => localStorage.getItem('keyfall.face')) === '0', 'switched off, and the switch is kept');
    await p.evaluate(() => window.__kf.life.set('face', true));
    await ctx.close(); }

  // phone: inside the canvas
  { const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
    const p = await open(ctx);
    await write(p, 'a', .5);
    let inside = true, f;
    for (let i = 0; i < 20; i++) { f = await face(p); if (f.x - f.size < 0 || f.x + f.size > 390 || f.y - f.size < 0 || f.y + f.size > 844) inside = false; await sleep(250); }
    ok(inside, 'on a phone the face stays inside the canvas', f);
    await front(p); await shot(p, 'phone');
    await ctx.close(); }

  // reduced motion: no wandering
  { const ctx = await b.newContext({ viewport: { width: 1280, height: 760 }, reducedMotion: 'reduce' });
    const p = await open(ctx);
    await write(p, 'a', .5); await write(p, 'i am so happy. ', 1);
    const f = await face(p);
    ok(f.shown && f.wob === 0, 'reduced motion: shown, without wandering', f);
    await ctx.close(); }

  ok(errs.length === 0, 'no console errors', errs);
  await b.close();
  console.log(fails ? fails + ' failed' : 'all passed');
  process.exitCode = fails ? 1 : 0;
})();
