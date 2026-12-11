require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
// 花靈 (v2.3): weather motes gather into a tilted ASCII face on a few moments, hold, then scatter along the wind.
// Saves close-up and scene screenshots in the hold phase for: warm, cold, storm, asleep, weeds, and phone.
// usage: node face-test.js <baseUrl>
const { chromium } = require('playwright');
const base = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = __dirname + '/shots/';
let fails = 0;
const ok = (cond, label, extra) => { console.log((cond ? 'PASS ' : 'FAIL ') + label + (extra !== undefined ? ' | ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : '')); if (!cond) fails++; };
const face = (p) => p.evaluate(() => window.__kf.life.state().face);
// Count bright pixels inside the gathered face box on the main canvas.
const inked = (p) => p.evaluate(() => {
  const f = window.__kf.life.state().face, v = document.getElementById('view'), k = v.width / innerWidth;
  const rx = Math.max(40, f.width * .6), ry = Math.max(40, f.width * .48);
  const x0 = Math.max(0, Math.floor((f.x - rx) * k)), y0 = Math.max(0, Math.floor((f.y - ry) * k));
  const w = Math.max(1, Math.min(v.width - x0, Math.ceil(2 * rx * k)));
  const h = Math.max(1, Math.min(v.height - y0, Math.ceil(2 * ry * k)));
  const d = v.getContext('2d').getImageData(x0, y0, w, h).data;
  let lit = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 180) lit++;
  return lit;
});
// Advance in small steps until the apparition reaches the hold phase (and pause loop so screenshot stays crisp).
const toHold = async (p, maxSteps = 40) => {
  for (let i = 0; i < maxSteps; i++) {
    const f = await face(p);
    if (f.shown && f.phase === 'hold') return f;
    await p.evaluate(() => window.__kf.advance(.1));
  }
  return face(p);
};
const shot = async (p, name) => {
  const f = await face(p), vp = p.viewportSize();
  const rw = Math.round(Math.max(80, f.width * .85)), rh = Math.round(Math.max(70, f.width * .7));
  const width = Math.min(vp.width, 2 * rw), height = Math.min(vp.height, 2 * rh);
  const x = Math.max(0, Math.min(vp.width - width, Math.round(f.x - width / 2)));
  const y = Math.max(0, Math.min(vp.height - height, Math.round(f.y - height / 2)));
  await p.screenshot({ path: out + 'face-' + name + '.png', clip: { x, y, width, height } });
  await p.screenshot({ path: out + 'face-' + name + '-scene.png' });
};
(async () => {
  const b = await chromium.launch();
  const errs = [];
  const open = async (ctx) => {
    const p = await ctx.newPage();
    p.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 200)));
    p.on('pageerror', (e) => errs.push('PAGEERR ' + String(e).slice(0, 300)));
    await p.goto(base); await sleep(1400);
    await p.evaluate(() => { localStorage.removeItem('keyfall.face'); window.__kf.solo(); window.__kf.pause(true); window.__kf.reset(7); window.__kf.advance(.2); });
    return p;
  };
  const write = (p, text, seconds) => p.evaluate(([t, s]) => { if (t) window.__kf.feed(t); if (s) window.__kf.advance(s); }, [text, seconds]);

  { const ctx = await b.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 });
    const p = await open(ctx);
    let f = await face(p);
    ok(f.shown === false && f.count === 0, 'no face before the first key', f);

    // 1. warm
    await write(p, 'the sun is warm and bright. we laugh and dance with joy. ', .2);
    f = await toHold(p);
    const warmLit = await inked(p);
    ok(f.shown && f.phase === 'hold' && f.key.startsWith('react:'), 'warm sentence gathers and holds', f);
    ok(warmLit > 30, 'warm face has bright pixels during hold', warmLit);
    await shot(p, 'warm');
    await write(p, '', 3.0);
    f = await face(p);
    ok(f.shown === false && f.phase === '', 'face scatters away with no permanent face left', f);

    // 2. cold (season change)
    await p.evaluate(() => { window.__kf.reset(7); window.__kf.advance(.1); });
    await write(p, 'hello ', .2);
    for (const line of ['sad lonely rain water. ', 'cold wet tears in the rain. ']) await write(p, line, .2);
    f = await toHold(p);
    const coldLit = await inked(p);
    ok(f.shown && f.phase === 'hold' && /^biome:(rain|autumn|frost|dusk|thorn)$/.test(f.key), 'cold season holds a face', f);
    ok(coldLit > 30, 'cold face has bright pixels during hold', coldLit);
    await shot(p, 'cold');

    // 3. storm
    await p.evaluate(() => { window.__kf.reset(7); window.__kf.advance(.1); });
    await write(p, 'hello ', .2);
    for (const line of ['i hate this! ', 'i am so angry and furious! ', 'rage and fear and panic! ']) await write(p, line, .2);
    f = await toHold(p);
    const stormLit = await inked(p);
    ok(f.shown && f.phase === 'hold', 'storm holds a face', f);
    ok(stormLit > 30, 'storm face has bright pixels during hold', stormLit);
    await shot(p, 'storm');

    // 4. asleep
    await write(p, '', 5.0);
    for (let i = 0; i < 65; i++) {
      await write(p, '', 1.0);
      f = await face(p);
      if (f.key === 'asleep' && f.shown) break;
    }
    f = await toHold(p, 30);
    const asleepLit = await inked(p);
    ok(f.shown && f.phase === 'hold' && f.key === 'asleep', 'asleep gathers and holds', f);
    ok(asleepLit > 30, 'asleep face has bright pixels during hold', asleepLit);
    await shot(p, 'asleep');

    // 5. weeds
    await p.evaluate(() => { window.__kf.reset(7); window.__kf.advance(.1); });
    await write(p, 'a', .2);
    for (let i = 0; i < 3; i++) await write(p, 'asdf jkl; qwer uiop zxcv bnm ', .3);
    f = await toHold(p);
    const weedsLit = await inked(p);
    ok(f.shown && f.phase === 'hold' && f.material === 'chaff', 'weeds gathers chaff face', f);
    ok(weedsLit > 30, 'weeds face has bright pixels during hold', weedsLit);
    await shot(p, 'weeds');

    // switch
    await p.evaluate(() => window.__kf.life.set('face', false));
    f = await face(p);
    ok(f.shown === false && await p.evaluate(() => localStorage.getItem('keyfall.face')) === '0', 'switched off and persisted');
    await p.evaluate(() => window.__kf.life.set('face', true));
    await ctx.close(); }

  // 6. phone: fits inside canvas
  { const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
    const p = await open(ctx);
    await write(p, 'the sun is warm and bright. ', .2);
    const f = await toHold(p);
    const phoneLit = await inked(p);
    const inside = f.x - f.width * .5 >= 0 && f.x + f.width * .5 <= 390 && f.y - f.width * .35 >= 0 && f.y + f.width * .35 <= 844;
    ok(f.shown && f.phase === 'hold' && inside, 'phone face stays inside canvas', f);
    ok(phoneLit > 20, 'phone face has bright pixels during hold', phoneLit);
    await shot(p, 'phone');
    await ctx.close(); }

  // reduced motion: not drawn, but #faceLabel updates
  { const ctx = await b.newContext({ viewport: { width: 1280, height: 760 }, reducedMotion: 'reduce' });
    const p = await open(ctx);
    await write(p, 'i am so happy and bright. ', .5);
    const f = await face(p);
    const label = await p.evaluate(() => document.getElementById('faceLabel').textContent);
    ok(f.shown === false && /^花靈：/.test(label), 'reduced motion does not draw, updates #faceLabel', { f, label });
    await ctx.close(); }

  ok(errs.length === 0, 'no console errors', errs);
  await b.close();
  console.log(fails ? fails + ' failed' : 'all passed');
  process.exitCode = fails ? 1 : 0;
})();
