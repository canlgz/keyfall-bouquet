require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
// Mashing: weeds on the table, their sound, clearing by sense, a shared room and the first mashing recital.
// usage: node weeds-test.js <baseUrl>   (rooms use ?transport=local, so no database is touched)
const { chromium } = require('playwright');
const base = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = __dirname + '/shots/';
let fails = 0;
const ok = (cond, label, extra) => { console.log((cond ? 'PASS ' : 'FAIL ') + label + (extra !== undefined ? ' | ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : '')); if (!cond) fails++; };
(async () => {
  const b = await chromium.launch();
  const errs = [];
  const open = async (ctx, url) => {
    const p = await ctx.newPage();
    p.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 200)));
    p.on('pageerror', (e) => errs.push('PAGEERR ' + String(e).slice(0, 300)));
    await p.goto(url); await sleep(1600); return p;
  };
  const st = (p) => p.evaluate(() => { const s = window.__kf.state(); return { eco: s.ecology, sounds: s.weedSounds, clearings: s.clearings, shown: s.weedsShown, audio: s.audio, demo: s.demo, mode: s.mp && s.mp.mode, hash: s.mp && s.mp.hash, hud: document.getElementById('sEco').textContent }; });

  // 1. solo: keys that spell nothing
  { const ctx = await b.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 });
    const p = await open(ctx, base);
    await p.evaluate(() => window.__kf.solo()); await sleep(300);
    await p.click('canvas', { position: { x: 640, y: 120 } });
    await p.keyboard.type('asdf jkl; asdf jkl; qwer uiop zxcv bnm,./ fjdksla; lkjhgfdsa ', { delay: 40 }); await sleep(2200);
    let s = await st(p);
    ok(s.eco.biome === 'weeds' && s.eco.weeds >= 5, 'mashing brings up the weeds biome', [s.eco.biome, s.eco.label, s.eco.weeds]);
    ok(/亂草荒徑/.test(s.hud), 'the status line names it', s.hud);
    ok(Math.abs(s.shown - s.eco.weeds) < .3, 'the thicket has grown to its level', [s.shown, s.eco.weeds]);
    ok(s.audio === 'running' && s.sounds >= 4, 'mashing is heard as rustling', [s.audio, s.sounds]);
    const cool = s.eco.heat;
    await p.keyboard.type('AAAAAAAAAAAA GGGGGGGGGG!!!!!!!! HHHHHHHHHH ', { delay: 30 }); await sleep(1500);
    s = await st(p);
    ok(s.eco.heat > cool + .2, 'shouting runs hotter', [cool, s.eco.heat, s.eco.label]);
    await p.screenshot({ path: out + 'weeds-solo.png' });
    const thick = s.eco.weeds;
    await p.keyboard.type('ok. i am tired today, but the morning light is warm and gentle, and i love this quiet garden. happy and grateful for hope and joy. ', { delay: 25 }); await sleep(2500);
    s = await st(p);
    ok(s.eco.weeds < thick - 5 && s.eco.biome !== 'weeds', 'saying something wears the weeds back', [thick, s.eco.weeds, s.eco.biome]);
    ok(s.clearings >= 1, 'the clearing is heard', s.clearings);
    await p.screenshot({ path: out + 'weeds-cleared.png' });
    // a reload keeps the level as a number
    await p.keyboard.type('qwer uiop zxcv bnm lkjhgfdsa poiuytrewq mnbvcxz asdfghjkl ', { delay: 25 }); await sleep(1800);
    const before = (await st(p)).eco.weeds;
    await p.reload(); await sleep(1800);
    s = await st(p);
    ok(before >= 3 && Math.abs(s.eco.weeds - before) < .02, 'the weeds are still there after a reload', [before, s.eco.weeds]);
    await ctx.close(); }

  // 2. a shared room: one seat mashes, the other sees it and clears it
  { const ctx = await b.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 1 });
    const url = base + (base.includes('?') ? '&' : '?') + 'transport=local#r-weeds' + Date.now().toString(36).slice(-5);
    const A = await open(ctx, url), B = await open(ctx, url);
    const join = async (p, i, n) => { await p.evaluate(([i, n]) => window.__kf.join(i, n).then(() => 'ok', (e) => 'ERR ' + e.message), [i, n]); for (let k = 0; k < 30; k++) { await sleep(300); if ((await st(p)).mode === 'seat') return; } };
    const feed = async (p, text, gap = 45) => { for (const c of text) { await p.evaluate((ch) => window.__kf.feed(ch), c); await sleep(gap); } };
    await join(A, 0, '亂'); await join(B, 1, '草');
    await feed(A, 'asdf jkl; qwer uiop zxcv bnm lkjhgfdsa poiuytrewq '); await sleep(2600);
    let a = await st(A), bb = await st(B);
    ok(a.eco.biome === 'weeds' && a.eco.weeds >= 4, 'weeds grow in a room', [a.eco.biome, a.eco.weeds]);
    ok(bb.eco.weeds === a.eco.weeds && bb.hash === a.hash, 'the other seat sees the same thicket', [bb.eco.weeds, a.eco.weeds]);
    await B.bringToFront(); await sleep(700); await B.screenshot({ path: out + 'weeds-room.png' });
    await feed(B, 'the warm morning light is gentle and i love this quiet garden. happy and grateful for hope and joy. '); await sleep(2600);
    a = await st(A); bb = await st(B);
    ok(a.eco.weeds < 1 && bb.eco.weeds === a.eco.weeds && bb.hash === a.hash, 'the other seat clears it for both', [a.eco.weeds, bb.eco.weeds]);
    for (const p of [A, B]) await p.evaluate(() => window.__kf.leave()).catch(() => {});
    await ctx.close(); }

  // 3. the first mashing recital overruns the table
  { const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const p = await open(ctx, base);
    await p.evaluate(() => window.__kf.solo()); await sleep(300);
    await p.evaluate(() => window.__kf.demo('keysmash'));
    let s, top = 0;
    for (let k = 0; k < 40; k++) { await sleep(1000); s = await st(p); top = Math.max(top, s.eco.weeds); if (top >= 11) break; }
    ok(top >= 11, 'the keysmash recital fills the table with weeds', top);
    await p.screenshot({ path: out + 'weeds-recital-phone.png' });
    const fps = await p.evaluate(() => new Promise((res) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 > 2000) res(n / 2); else requestAnimationFrame(f); }; requestAnimationFrame(f); }));
    console.log('fps at a full thicket on a phone-sized screen', fps);
    await ctx.close(); }

  console.log('errors', JSON.stringify(errs.slice(0, 6)), '| fails', fails);
  await b.close();
})();
