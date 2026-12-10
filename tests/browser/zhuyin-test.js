require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
// Zhuyin keys typed in English mode, typing rhythm, the zhuyin recital, and whose weeds are whose in a room.
// usage: node zhuyin-test.js <baseUrl>   (rooms use ?transport=local, so no database is touched)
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
  const st = (p) => p.evaluate(() => { const s = window.__kf.state(); return { eco: s.ecology, zhuyin: s.zhuyin, held: s.held, rhythm: s.rhythm, tags: s.tags.map((t) => t.word), weedBy: s.weedBy, weedShare: s.weedShare,
    mode: s.mp && s.mp.mode, hash: s.mp && s.mp.hash, hud: document.getElementById('sEco').textContent, beat: document.getElementById('sRhythmWrap').hidden ? '' : document.getElementById('sRhythm').textContent, toast: document.getElementById('toast').textContent }; });

  // 1. solo: a sentence typed on zhuyin keys with the keyboard left in English
  { const ctx = await b.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 });
    const p = await open(ctx, base);
    await p.evaluate(() => window.__kf.solo()); await sleep(300);
    await p.click('canvas', { position: { x: 640, y: 120 } });
    await p.keyboard.type('su3cl3', { delay: 70 }); await sleep(200);
    let s = await st(p);
    ok(s.zhuyin === 2 && /你好/.test(s.toast), 'su3cl3 is heard as 你好', [s.zhuyin, s.toast]);
    await p.keyboard.type(', ji3rup wu0 cp3d9 vup . vu,4vu,4su3qo6ji3. ', { delay: 70 }); await sleep(1800);
    s = await st(p);
    ok(s.tags.includes('開心') && s.tags.includes('你好'), 'the decoded words hang on the bouquet as Chinese', s.tags);
    ok(s.eco.v > 0 && s.eco.weeds === 0, 'and read warm, with no weeds', [s.eco.label, s.eco.v, s.eco.weeds]);
    ok(s.beat === '流暢' || s.beat === '急促', 'an even hand shows as a rhythm', [s.beat, s.rhythm]);
    await p.screenshot({ path: out + 'zhuyin-solo.png' });
    // English and mashing afterwards are still English and mashing
    await p.keyboard.type('to do so, i am happy. asdf jkl; qwer uiop zxcv bnm ', { delay: 40 }); await sleep(1500);
    const after = await st(p);
    ok(after.zhuyin === s.zhuyin && after.tags.includes('happy') && after.eco.weeds > 0, 'English and mashing are left alone', [after.zhuyin, after.tags, after.eco.weeds]);
    // hesitation: stop twice inside a sentence
    await p.keyboard.type('i think that', { delay: 150 }); await sleep(3200);
    await p.keyboard.type(' maybe', { delay: 150 }); await sleep(3200);
    await p.keyboard.type(' i ', { delay: 150 }); await sleep(400);
    s = await st(p);
    ok(s.beat === '遲疑' && s.rhythm.pace < 1, 'stopping inside a sentence reads as hesitation', [s.beat, s.rhythm]);
    await ctx.close(); }

  // 2. the zhuyin recital on a phone-sized screen
  { const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const p = await open(ctx, base);
    await p.evaluate(() => window.__kf.solo()); await sleep(300);
    await p.evaluate(() => window.__kf.demo('zhuyin'));
    let s, shot = false;
    for (let k = 0; k < 60; k++) { await sleep(1000); s = await st(p); if (!shot && s.zhuyin >= 14) { shot = true; await p.screenshot({ path: out + 'zhuyin-recital-phone.png' }); } if (s.zhuyin >= 40) break; }
    ok(s.zhuyin >= 40, 'the recital is read as Chinese from start to end', s.zhuyin);
    ok(s.eco.weeds === 0 && s.eco.scored >= 6, 'none of it counts as mashing', [s.eco.weeds, s.eco.scored, s.eco.label]);
    const wide = await p.evaluate(() => { const el = document.querySelector('.stats'); return el.scrollWidth <= el.clientWidth + 1; });
    ok(wide, 'the status line still fits a phone');
    await ctx.close(); }

  // 3. a shared room: the thicket remembers whose it is
  { const ctx = await b.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 });
    const url = base + (base.includes('?') ? '&' : '?') + 'transport=local#r-zy' + Date.now().toString(36).slice(-5);
    const A = await open(ctx, url), B = await open(ctx, url);
    const join = async (p, i, n) => { await p.evaluate(([i, n]) => window.__kf.join(i, n).then(() => 'ok', (e) => 'ERR ' + e.message), [i, n]); for (let k = 0; k < 30; k++) { await sleep(300); if ((await st(p)).mode === 'seat') return; } };
    const feed = async (p, text, gap = 45) => { for (const c of text) { await p.evaluate((ch) => window.__kf.feed(ch), c); await sleep(gap); } };
    await join(A, 0, '阿明'); await join(B, 1, '小華');
    await feed(B, 'asdf jkl; qwer uiop zxcv bnm lkjhgfdsa poiuytrewq mnbvcxz fjdksla; '); await sleep(2600);
    let a = await st(A), bb = await st(B);
    const by = a.weedBy.split(',').map(Number), share = a.weedShare.split(',').map(Number);
    ok(by[1] > 3 && by[0] === 0 && a.weedBy === bb.weedBy, 'the weeds are counted to the seat that mashed', a.weedBy);
    ok(share[1] > 1.8 && share[0] < .6, 'that seat has the tall thicket', a.weedShare);
    ok(/多半是小華打的/.test(a.hud), 'and the status line says so', a.hud);
    await A.bringToFront(); await sleep(900); await A.screenshot({ path: out + 'zhuyin-room-weeds.png' });
    await feed(A, 'su3cl3, ji3rup wu0 cp3d9 vup . vu,4vu,4su3qo6ji3. '); await sleep(2600);
    a = await st(A); bb = await st(B);
    ok(a.tags.includes('開心') && bb.tags.includes('開心') && a.hash === bb.hash, 'zhuyin keys are decoded the same for both seats', [a.tags, bb.tags]);
    ok(a.eco.weeds < by[1] - .5, 'and they wear the weeds back', [by[1], a.eco.weeds]);
    for (const p of [A, B]) await p.evaluate(() => window.__kf.leave()).catch(() => {});
    await ctx.close(); }

  console.log('errors', JSON.stringify(errs.slice(0, 6)), '| fails', fails);
  await b.close();
})();
