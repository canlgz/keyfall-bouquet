// Usage: node demo-test.js [baseUrl]
const { chromium } = require('playwright');
const fs = require('fs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const base = process.argv[2] || 'http://localhost:8765/index.html?transport=local';
const RECITALS = (0, eval)('(' + (() => { const s = fs.readFileSync(__dirname + '/../recitals.js', 'utf8'); return s.slice(s.indexOf('['), s.lastIndexOf(']') + 1); })() + ')');
let fails = 0;
const ok = (cond, label, extra = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + label + (extra ? ' | ' + extra : '')); if (!cond) fails++; };
(async () => {
  const b = await chromium.launch();
  const errs = [];
  const open = async (opts, url = base) => {
    const ctx = await b.newContext(opts); const p = await ctx.newPage();
    p.on('pageerror', (e) => errs.push('PAGEERR ' + String(e).slice(0, 200)));
    p.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 200)));
    await p.goto(url); await sleep(1300); await p.evaluate(() => window.__kf.solo()); await sleep(400);
    return p;
  };
  const st = (p) => p.evaluate(() => { const s = window.__kf.state(); return { demo: s.demo, dry: +s.dry.toFixed(3), plea: s.plea, mound: s.mound, typed: s.typed, flowers: s.flowers.length, tags: s.tags.map((t) => t.word), mode: s.mp.mode }; });
  const sub = (p) => p.evaluate(() => ({ active: document.getElementById('recital').classList.contains('active'), cap: document.getElementById('recitalCaption').textContent, prev: document.getElementById('recitalPrevious').textContent, cur: document.getElementById('recitalCurrent').textContent, btn: document.getElementById('demo').textContent, btnHidden: document.getElementById('demo').hidden }));
  const desk = { viewport: { width: 1280, height: 760 }, deviceScaleFactor: 1 };

  // A. chooser, real-time start
  const P = await open(desk);
  await P.keyboard.type('abc', { delay: 40 }); await sleep(300);
  await P.click('#demo'); await sleep(350);
  const choices = await P.$$eval('#recitalChoices button', (bs) => bs.map((x) => x.textContent.trim()));
  console.log('choices:', JSON.stringify(choices));
  ok(choices.length === RECITALS.length, 'chooser lists all pieces');
  await P.screenshot({ path: __dirname + '/shots/demo-chooser.png' });
  await P.click('#recitalChoices button >> nth=0'); await sleep(500);
  let s = await st(P), u = await sub(P);
  ok(s.demo && s.demo.id === 'congcong' && s.typed === 0, 'recital started on a fresh bouquet', JSON.stringify(s.demo));
  ok(u.active && u.btn.includes('停止'), 'subtitle overlay active, button reads stop', JSON.stringify(u));
  await sleep(7000); s = await st(P); u = await sub(P);
  console.log('after 7.5s real time:', JSON.stringify(s.demo), JSON.stringify(u), 'flowers', s.flowers, 'typed', s.typed);
  ok(s.typed > 10, 'letters are being typed in real time');
  await P.screenshot({ path: __dirname + '/shots/demo-typing.png' });
  // letters start from the subtitle: sample faller heights right after a letter
  // B. run the whole piece with virtual time, collecting finished subtitle lines
  const runPiece = async (p, id, shots) => {
    const piece = RECITALS.find((x) => x.id === id);
    const expected = piece.lines.filter((x) => typeof x === 'string' && x);
    await p.evaluate((i) => { window.__kf.pause(true); window.__kf.demo(i); }, id);
    const seen = []; let last = '', restMax = [], rest = -1, wasRest = false, endSeen = false, pleaInRest = [], lapseMax = [], guard = 0, curBad = 0, restText = [];
    for (;;) {
      await p.evaluate(() => window.__kf.advance(0.4));
      const x = await st(p), y = await sub(p);
      if (!x.demo) break;
      if (y.prev && y.prev !== last) { seen.push(y.prev); last = y.prev; }
      if (x.demo.resting) {
        if (!wasRest) { rest++; restMax[rest] = 0; lapseMax[rest] = 0; pleaInRest[rest] = ''; restText[rest] = ''; }
        restMax[rest] = Math.max(restMax[rest], x.dry); lapseMax[rest] = Math.max(lapseMax[rest], x.demo.lapse);
        if (x.plea) pleaInRest[rest] = x.plea;
        restText[rest] = y.cur;
        const n = piece.lines.filter((q) => q && typeof q === 'object' && q.rest)[rest].rest;
        if (shots && x.demo.lapse > n * 0.97 && !shots['r' + rest]) { shots['r' + rest] = 1; await p.screenshot({ path: __dirname + `/shots/demo-${id}-rest${rest}.png` }); }
      } else if (!x.demo.done) {
        const line = piece.lines[x.demo.line];
        if (typeof line === 'string' && line && !line.startsWith(y.cur.trim()) && y.cur.trim()) curBad++;
      }
      if (x.demo.done && !endSeen) { endSeen = true; console.log(id, 'closing row:', JSON.stringify(y.cur), 'typed', x.demo.typed, '/', x.demo.total, 'state typed', x.typed); if (shots) await p.screenshot({ path: __dirname + `/shots/demo-${id}-end.png` }); }
      wasRest = x.demo.resting;
      if (++guard > 2500) { console.log('guard hit'); break; }
    }
    const fin = await st(p), fs2 = await sub(p);
    const total = [...expected.join('')].length;
    ok(JSON.stringify(seen) === JSON.stringify(expected), id + ': every finished subtitle line matches the text in order', `${seen.length}/${expected.length} lines`);
    if (JSON.stringify(seen) !== JSON.stringify(expected)) for (let i = 0; i < expected.length; i++) if (seen[i] !== expected[i]) { console.log('  first mismatch at', i, JSON.stringify(seen[i]), 'vs', JSON.stringify(expected[i])); break; }
    ok(fin.typed === total, id + ': letters typed equals letters in the text', fin.typed + ' vs ' + total);
    ok(curBad === 0, id + ': line in progress is always a prefix of the right line', 'bad samples ' + curBad);
    ok(restMax.length === 2 && restMax[0] > 0.45 && restMax[0] < 0.8 && restMax[1] >= 0.999, id + ': first rest dries partly, second fully', JSON.stringify(restMax) + ' lapse ' + JSON.stringify(lapseMax) + ' plea ' + JSON.stringify(pleaInRest));
    console.log(id, 'rest row text:', JSON.stringify(restText));
    ok(endSeen && !fs2.active && fs2.btn.trim() === '示範', id + ': closing message shown, then overlay gone and button reset', JSON.stringify(fs2));
    ok(fin.dry < 0.05, id + ': bouquet is rescued by the end', 'dry ' + fin.dry + ' flowers ' + fin.flowers + ' tags ' + fin.tags.join(','));
    await p.evaluate(() => window.__kf.pause(false));
    return fin;
  };
  const t0 = Date.now();
  await runPiece(P, 'congcong', {});
  console.log('congcong virtual run took', ((Date.now() - t0) / 1000).toFixed(0), 's');
  await runPiece(P, 'kangqiao', {});
  const d = await runPiece(P, 'daffodils', {});
  ok(d.tags.length >= 3, 'English piece grows word tags', d.tags.join(','));

  // C. taking over and stopping
  await P.evaluate(() => window.__kf.demo('kangqiao')); await sleep(3500);
  let before = await st(P);
  await P.mouse.click(110, 430); await sleep(400);
  let after = await st(P);
  const toast = await P.evaluate(() => document.getElementById('toast').textContent);
  ok(after.demo && toast.includes('示範中'), 'tap beside the bouquet during a recital does not stop it and shows the toast', toast);
  await P.mouse.click(640, 400); await sleep(400);
  const card = await P.evaluate(() => window.__kf.state().card);
  ok((await st(P)).demo, 'tap on a flower during a recital does not stop it', card);
  await P.evaluate(() => window.__kf.card(null)); await sleep(200);
  await P.keyboard.press('q'); await sleep(500);
  after = await st(P);
  ok(!after.demo && after.typed >= before.typed + 1, 'typing a key takes over (recital stops, key lands)', `typed ${before.typed} -> ${after.typed}`);
  const typedAfterTakeover = after.typed; await sleep(2500);
  ok((await st(P)).typed === typedAfterTakeover, 'no more letters arrive after taking over');
  await P.evaluate(() => window.__kf.demo('kangqiao')); await sleep(2500);
  before = await st(P); await P.keyboard.press('Escape'); await sleep(400); after = await st(P);
  ok(!after.demo && after.typed === before.typed, 'Escape stops the recital without typing');
  await P.evaluate(() => window.__kf.demo('kangqiao')); await sleep(2000);
  await P.click('#demo'); await sleep(400); after = await st(P);
  ok(!after.demo && !(await P.evaluate(() => document.getElementById('panel').open)), 'the button stops a running recital without opening the chooser');
  await P.evaluate(() => window.__kf.demo('kangqiao')); await sleep(2000);
  await P.click('#reset'); await sleep(500); after = await st(P);
  ok(!after.demo && after.typed === 0, 'reseeding stops the recital');

  // D. real-time look at a rest: jump to just before the first rest, then watch
  await P.evaluate(() => { window.__kf.pause(true); window.__kf.demo('kangqiao'); });
  for (let i = 0; i < 400; i++) { await P.evaluate(() => window.__kf.advance(0.4)); const x = await st(P); if (x.demo.resting) break; }
  await P.evaluate(() => window.__kf.pause(false));
  await sleep(4500); await P.screenshot({ path: __dirname + '/shots/demo-rest-live-a.png' }); console.log('live rest a', JSON.stringify((await st(P)).demo), JSON.stringify(await sub(P)));
  await sleep(4500); await P.screenshot({ path: __dirname + '/shots/demo-rest-live-b.png' }); console.log('live rest b', JSON.stringify(await st(P)));
  await sleep(4000); await P.screenshot({ path: __dirname + '/shots/demo-resume-live.png' }); console.log('live resume', JSON.stringify(await st(P)), JSON.stringify(await sub(P)));
  const fps = await P.evaluate(() => new Promise((r) => { let n = 0, t0 = performance.now(); const f = () => { n++; performance.now() - t0 > 2000 ? r(n / 2) : requestAnimationFrame(f); }; f(); }));
  console.log('fps during recital', fps);
  await P.evaluate(() => window.__kf.demo(null));

  // E. phone: longest lines fit
  const Ph = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const menuVisible = await Ph.evaluate(() => getComputedStyle(document.getElementById('more')).display !== 'none');
  if (menuVisible) { await Ph.click('#more'); await sleep(200); }
  await Ph.click('#demo'); await sleep(300); await Ph.screenshot({ path: __dirname + '/shots/demo-phone-chooser.png' });
  await Ph.click('#recitalChoices button >> nth=0'); await sleep(400);
  ok(!!(await st(Ph)).demo, 'phone: chooser starts a recital from the overflow menu');
  for (const [id, len] of [['congcong', 22], ['daffodils', 41]]) {
    const piece = RECITALS.find((x) => x.id === id);
    const target = piece.lines.findIndex((x) => typeof x === 'string' && [...x].length === len);
    await Ph.evaluate((i) => { window.__kf.pause(true); window.__kf.demo(i); }, id);
    let fit = null;
    for (let i = 0; i < 2000; i++) {
      await Ph.evaluate(() => window.__kf.advance(0.4));
      const x = await st(Ph); if (!x.demo) break;
      if (x.demo.line === target) {
        const m = await Ph.evaluate(() => { const r = document.getElementById('recitalCurrent'), k = document.getElementById('recitalInk').getBoundingClientRect(), c = document.getElementById('recital').getBoundingClientRect(); return { text: r.textContent, left: k.left, right: k.right, top: c.top, bottom: c.bottom, vw: innerWidth, bar: document.getElementById('topBar').getBoundingClientRect().bottom }; });
        if ([...m.text.trim()].length >= len - 1) { fit = m; await Ph.screenshot({ path: __dirname + `/shots/demo-phone-${id}.png` }); break; }
      }
    }
    ok(fit && fit.left >= 0 && fit.right <= fit.vw && fit.top >= fit.bar - 6, `phone: longest ${id} line (${len}) fits on one row under the top bar`, JSON.stringify(fit));
    await Ph.evaluate(() => { window.__kf.demo(null); window.__kf.pause(false); });
  }

  // F. rooms: no demo button in a seat
  const R = await open(desk, base + '#r-dm' + (Date.now() % 100000));
  // Taking a seat goes over the live network, and is refused until the room has connected: ask again until it is given.
  let joined = '';
  for (let k = 0; k < 20; k++) {
    joined = await R.evaluate(() => window.__kf.join(0, '阿明').then((x) => 'ok ' + x, (e) => 'ERR ' + e.message));
    await sleep(400);
    if (await R.evaluate(() => window.__kf.state().mp.mode) === 'seat') break;
  }
  const rb = await R.evaluate(() => { const e = document.getElementById('demo'); return { hidden: e.hidden || getComputedStyle(e).display === 'none', mode: window.__kf.state().mp.mode }; });
  ok(rb.mode === 'seat' && rb.hidden, 'in a seat the demo button is hidden', JSON.stringify(rb) + ' join: ' + joined);
  await R.evaluate(() => window.__kf.demo('congcong')); await sleep(300);
  ok(!(await st(R)).demo, 'demo hook does nothing in a room');
  console.log('errors', JSON.stringify(errs.slice(0, 6)));
  ok(errs.length === 0, 'no console errors');
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
  await b.close(); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('TEST CRASHED', e); process.exit(2); });
