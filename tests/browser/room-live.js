require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
// Version 3 rooms: reading, moods, shared feeling, shared scenes. usage: node v3-room.js <baseUrl> <room> <tag>
const { chromium } = require('playwright');
const [base, room, tag] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = __dirname + '/shots/';
let fails = 0;
const ok = (cond, label, extra) => { console.log((cond ? 'PASS ' : 'FAIL ') + label + (extra !== undefined ? ' | ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : '')); if (!cond) fails++; };
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 });
  const errs = [];
  const open = async (name) => {
    const p = await ctx.newPage();
    p.on('console', (m) => m.type() === 'error' && errs.push(name + ': ' + m.text().slice(0, 200)));
    p.on('pageerror', (e) => errs.push(name + ' PAGEERR ' + String(e).slice(0, 300)));
    await p.goto(base + '#r-' + room); await sleep(2500); return p;
  };
  const join = async (p, i, n) => { await p.evaluate(([i, n]) => window.__kf.join(i, n).then(() => 'ok', (e) => 'ERR ' + e.message), [i, n]); for (let k = 0; k < 30; k++) { await sleep(400); if (await p.evaluate(() => window.__kf.state().mp.mode) === 'seat') return; } };
  const st = (p) => p.evaluate(() => { const s = window.__kf.state(); return { mode: s.mp.mode, hash: s.mp.hash, tags: s.tags.map((t) => t.word), read: s.flowers.filter((f) => f.sem && f.sem.n).length, res: s.res, moods: s.moods, scenes: s.scenes, focus: s.focus, typed: s.typed, toast: document.getElementById('toast').textContent }; });
  const feed = async (p, text, gap = 70) => { for (const c of text) { await p.evaluate((ch) => window.__kf.feed(ch), c); await sleep(gap); } };
  const A = await open('A'), B = await open('B');
  await join(A, 0, '阿明'); await join(B, 1, '小芸');
  const W = await open('W'); await W.evaluate(() => window.__kf.watch().then(() => 'ok', (e) => 'ERR ' + e.message)); await sleep(800);

  // 1. reading in rooms
  await feed(A, 'I understand that hate is only fear '); await sleep(1500);
  let a = await st(A), bb = await st(B);
  // The two clients are asked one after the other over a live network: wait until they have settled.
  for (let k = 0; k < 20 && !(a.read >= 1 && bb.read === a.read); k++) { await sleep(300); a = await st(A); bb = await st(B); }
  ok(a.tags.includes('understand') && !a.tags.includes('stand') && !a.tags.includes('that'), 'rooms read whole words', a.tags);
  ok(a.read >= 1 && bb.read === a.read, 'flowers in a room carry readings on both clients', [a.read, bb.read]);
  ok(a.moods && a.moods[0] && a.moods[0].v < 0, 'seat 0 mood is cold', a.moods);
  await feed(B, '我今天很難過，一個人'); await sleep(2600);
  bb = await st(B); a = await st(A);
  ok(a.tags.some((t) => /[\u4e00-\u9fff]/.test(t)) && a.moods[1] && a.moods[1].v < 0 && bb.moods[1] && bb.moods[1].v < 0, 'Chinese is read in rooms: a tag appears and seat 1 turns cold on both clients', [a.tags, a.moods[1]]);
  console.log('  res after cold words from both', JSON.stringify(a.res), 'toast A:', a.toast, '| B:', bb.toast);

  // 2. shared feeling
  await feed(A, 'the rain falls on the river '); await sleep(300);
  await feed(B, 'rain and tears and the sea '); await sleep(1800);
  a = await st(A); bb = await st(B); const w = await st(W);
  ok(a.res && a.res.level > 0.1, 'shared feeling raises the level', a.res);
  ok(/同感/.test(a.toast + bb.toast + w.toast) || a.res.level > 0.3, 'a moment was announced', [a.toast, bb.toast]);
  await A.bringToFront(); await sleep(500); await A.screenshot({ path: out + tag + '-room-res.png' });

  // 3. shared scenes
  const slot = await A.evaluate(() => window.__kf.scene('moon', 3));
  const moon = (s) => s.scenes.find((x) => x.slot === 3 && x.kind === 'moon');
  // A live database takes a moment: wait for the other seat instead of a fixed pause.
  for (let k = 0; k < 20; k++) { await sleep(400); bb = await st(B); if (moon(bb) && bb.focus === 3) break; }
  a = await st(A);
  ok(slot === 3 && !!moon(bb) && bb.focus === 3, 'a scene placed by one seat appears for the other with the focus', [bb.focus, bb.scenes.map((x) => [x.slot, x.kind])]);
  await feed(B, 'the moon is bright tonight and we both look up '); await sleep(1800);
  a = await st(A); bb = await st(B); const w2 = await st(W);
  ok(moon(a) && moon(a).n >= 30 && moon(bb) && moon(a).n === moon(bb).n && moon(w2) && moon(w2).n === moon(a).n, 'the other seat writes into it, everyone sees the same text', [moon(a) && moon(a).n, moon(bb) && moon(bb).n, moon(w2) && moon(w2).n]);
  await A.evaluate(() => window.__kf.focus(null)); await sleep(1000);
  await feed(A, 'gentle garden '); await sleep(1800);
  a = await st(A); bb = await st(B); const w3 = await st(W);
  ok(bb.focus === null, 'the focus returns for everyone', bb.focus);
  ok(a.hash === bb.hash && a.hash === w3.hash, 'all three clients converge', [a.hash, bb.hash, w3.hash]);
  await B.bringToFront(); await sleep(600); await B.screenshot({ path: out + tag + '-room-scene.png' });

  // 4. late joiner
  const L = await open('L'); await join(L, 2, '晚到'); await sleep(2500);
  const l = await st(L); a = await st(A);
  ok(l.hash === a.hash && l.scenes.length === a.scenes.length && !!moon(l) && moon(l).n === moon(a).n && l.read === a.read, 'a late joiner restores readings and scenes', [l.hash, a.hash, l.scenes.length, a.scenes.length, l.read, a.read]);
  await L.bringToFront(); await sleep(600); await L.screenshot({ path: out + tag + '-room-late.png' });
  for (const p of [A, B, L]) await p.evaluate(() => window.__kf.leave()).catch(() => {});
  await sleep(1200);
  console.log('errors', JSON.stringify(errs.slice(0, 6)), '| fails', fails);
  await b.close();
})();
