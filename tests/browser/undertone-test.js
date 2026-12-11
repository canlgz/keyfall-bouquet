require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
// v2.1, the feeling under the words: a carrier word that seeps into its colour, petals that breathe
// between what was said and what was meant, a sentence re-read, the compass's two layers and the
// article curve's surface line. The model is stood in for by __kf.judge.oracle; nothing goes out.
// usage: node undertone-test.js <baseUrl>
const { chromium } = require('playwright');
const base = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = __dirname + '/shots/';
let fails = 0;
const ok = (cond, label, extra) => { console.log((cond ? 'PASS ' : 'FAIL ') + label + (extra !== undefined ? ' | ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : '')); if (!cond) fails++; };
(async () => {
  const b = await chromium.launch();
  const errs = [];
  const ctx = await b.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  p.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 200)));
  p.on('pageerror', (e) => errs.push('PAGEERR ' + String(e).slice(0, 300)));
  await p.goto(base); await sleep(1600);
  await p.evaluate(() => window.__kf.solo()); await sleep(300);
  await p.evaluate(() => {
    const w = (t, f, v, a, role = '情') => ({t, role, f, v, a, c: '無'});
    const part = (f, v, a, more = {}) => ({words: [], surface: {f, v}, f, v, a, c: '無', blend: '無', gap: 0, arc: '推進', tempo: '穩', open: false, ...more});
    const table = {
      '天氣很好，陽光很暖。': part('喜', 76, 18, {arc: '鋪陳', tempo: '緩', words: [w('陽光很暖', '喜', 82, 20)]}),
      '我一個人去了我們常去的那家店。': part('念', -48, 43, {surface: {f: '無', v: -5}, gap: 2, arc: '轉折', words: [w('一個人', '哀', -54, 40), w('那家店', '念', -31, 30, '象')]}),
      '點了兩杯咖啡。': part('失', -59, 49, {surface: {f: '無', v: 0}, gap: 2, arc: '高點', tempo: '頓', words: [w('兩杯咖啡', '失', -62, 49, '象')]}),
      '我們笑得好大聲，像以前一樣。': part('喜', 62, 44, {words: [w('笑得好大聲', '喜', 62, 44)]}),
      '散場後，我在車上哭了很久。': part('哀', -84, 72, {arc: '轉折', tempo: '頓', words: [w('哭了很久', '哀', -84, 72)]})
    };
    window.__kf.judge.mode('llm');
    window.__kf.judge.oracle(req => ({parts: req.parts.map(t => table[t] || part('無', 0, 0)), para: {f: '無', v: 0, a: 0, c: '無', turn: 0},
      revise: req.parts[0] === '散場後，我在車上哭了很久。' ? [{n: 1, f: '哀', v: -30, a: 40}] : [], echo: ''}));
  });
  const st = () => p.evaluate(() => { const s = window.__kf.state(); return {tags: s.tags.map(t => ({word: t.word, hue: t.hue, ink: t.ink, role: t.role, bleeding: t.bleeding})),
    faces: s.flowers.filter(f => f.face).map(f => f.face), eco: s.ecology.biome, compass: !document.getElementById('compassWrap').hidden, mark: document.getElementById('readMark').textContent,
    flow: window.__kf.life.state().flow}; });
  for (const text of ['天氣很好，陽光很暖。', '我一個人去了我們常去的那家店。']) { await p.evaluate(t => window.__kf.feed(t), text); await sleep(1200); }
  await p.evaluate(() => window.__kf.feed('點了兩杯咖啡。')); await sleep(250);
  let s = await st();
  const cups = s.tags.find(t => t.word === '兩杯咖啡');
  ok(cups && cups.role === '象' && cups.ink < .5, 'a carrier word lands pale', cups);
  await p.screenshot({ path: out + 'undertone-1-carrier.png' });
  await sleep(1900);
  s = await st();
  const later = s.tags.find(t => t.word === '兩杯咖啡');
  ok(later && later.ink === 1 && later.hue === 357, 'and seeps into the colour of loss', later);
  ok(s.faces.some(f => f.dis > .6), 'a flower breathes between the colour said and the colour meant', s.faces);
  ok(s.compass && s.flow.some(pt => pt.gap >= 2), 'the compass shows both layers of a sentence', s.flow);
  ok(/字面/.test(s.mark), 'the line under the bouquet names the surface', s.mark);
  await p.screenshot({ path: out + 'undertone-2-seeped.png' });
  await p.evaluate(() => window.__kf.feed('\n')); await sleep(300);
  await p.evaluate(() => window.__kf.feed('我們笑得好大聲，像以前一樣。')); await sleep(1500);
  await p.evaluate(() => window.__kf.feed('散場後，我在車上哭了很久。')); await sleep(400);
  s = await st();
  ok(s.tags.some(t => t.word === '笑得好大聲' && t.bleeding), 'a later sentence re-reads an earlier one: its word is changing colour', s.tags);
  ok(s.flow.some(pt => pt.ghost), 'and its point moves on the compass', s.flow);
  await p.screenshot({ path: out + 'undertone-3-reread.png' });
  // the article curve with its surface line
  await p.evaluate(() => window.__kf.reset(5)); await sleep(300);
  const started = await p.evaluate(() => window.__kf.judge.article('天氣很好，陽光很暖。\n我一個人去了我們常去的那家店。\n點了兩杯咖啡。', true));
  ok(started, 'an article is read in hindsight');
  for (let i = 0; i < 60; i++) { await sleep(1000); const a = await p.evaluate(() => window.__kf.state().article); if (!a || a.done) break; }
  await sleep(3500);
  const read = await p.evaluate(() => window.__kf.judge.read());
  ok(read && read[1].gap === 2 && read[1].turning, 'its sentences carry surface, gap and the turn', read && read.map(x => [x.arc, x.gap, x.surface]));
  await p.screenshot({ path: out + 'undertone-4-article.png' });
  ok(!errs.length, 'no page errors', errs);
  await b.close();
  console.log(fails ? fails + ' FAILED' : 'ALL PASS');
  process.exitCode = fails ? 1 : 0;
})();
