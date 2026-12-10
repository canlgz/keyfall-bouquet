require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
// 讀我的文章: paste box, per-sentence reading, the curve, look-back, saving, and that nothing of the text is kept.
// usage: node article-test.js <baseUrl>
const { chromium, devices } = require('playwright');
const base = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = __dirname + '/shots/';
let fails = 0;
const ok = (cond, label, extra) => { console.log((cond ? 'PASS ' : 'FAIL ') + label + (extra !== undefined ? ' | ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : '')); if (!cond) fails++; };
const ZH = `今天早上陽光很好，我泡了一杯茶，坐在窗邊看書。
朋友傳訊息來，說她要結婚了，我真的很替她開心！
可是掛上電話之後，房間忽然變得很安靜……
我想起去年冬天，想起那些沒有說出口的話，想起一個人走回家的夜晚。
好累。好想哭。
為什麼總是這樣？
後來雨停了，風很溫柔，月亮從雲後面出來。
我告訴自己，慢慢來，沒關係。
明天，還是要好好地開花。`;
const EN = `The morning was bright and I felt calm. Then the phone rang, and everything broke. I cried. I was so tired, so alone, so afraid... But the rain stopped. A friend came with warm bread and a gentle smile. We laughed again.`;
(async () => {
  const b = await chromium.launch();
  const errs = [];
  const open = async (ctx, url) => {
    const p = await ctx.newPage();
    p.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 200)));
    p.on('pageerror', (e) => errs.push('PAGEERR ' + String(e).slice(0, 300)));
    await p.goto(url); await sleep(1600); await p.evaluate(() => window.__kf.solo()); await sleep(300); return p;
  };
  const st = (p) => p.evaluate(() => { const s = window.__kf.state(); const id = (x) => document.getElementById(x); return { art: s.article, eco: s.ecology, tags: s.tags.map((t) => t.word), chars: s.typed,
    steps: s.flowers.filter((f) => f.planted).reduce((sum, f) => sum + f.steps, 0), planted: s.flowers.filter((f) => f.planted).length, looks: s.flowers.map((f) => f.look), arc: !id('arcWrap').hidden, count: id('sCount').textContent, flowers: +id('sFlowers').textContent, note: id('arcNote').textContent, caption: id('recitalCaption').textContent, line: id('recitalCurrent').textContent, hud: id('sEco').textContent, demo: id('demo').textContent }; });
  const done = async (p, limit = 90) => { for (let i = 0; i < limit; i++) { await sleep(1000); const s = await p.evaluate(() => window.__kf.state().article); if (!s || s.done) return s; } return null; };

  // 1. the box in the 示範 panel
  { const ctx = await b.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 });
    const p = await open(ctx, base);
    await p.click('#demo'); await sleep(300);
    ok(await p.isVisible('#articleOpen') && !(await p.isVisible('#articleText')), 'the panel offers 讀我的文章, folded');
    await p.click('#articleOpen'); await sleep(200);
    ok(await p.isVisible('#articleText'), 'it unfolds into a text box');
    await p.click('#articleStart'); await sleep(200);
    ok(/先貼上/.test(await p.textContent('#articleNote')) && !(await st(p)).art, 'an empty box does not start');
    const before = (await st(p)).chars;
    await p.click('#articleText'); await p.keyboard.type('happy day. ', { delay: 30 }); await sleep(300);
    let s = await st(p);
    ok(s.chars === before && (await p.inputValue('#articleText')) === 'happy day. ', 'typing in the box stays in the box', [before, s.chars]);
    await p.fill('#articleText', '好'.repeat(1600)); await sleep(100);
    ok(/1600 \/ 1500/.test(await p.textContent('#articleCount')) && /超過/.test(await p.textContent('#articleNote')), 'past the limit it says so', await p.textContent('#articleCount'));
    await p.setInputFiles('#articleFile', { name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from(ZH, 'utf8') }); await sleep(300);
    ok((await p.inputValue('#articleText')) === ZH, 'a text file fills the box');
    await p.screenshot({ path: out + 'article-panel.png' });
    await p.click('#articleSpeed'); await sleep(100);
    ok(/快讀/.test(await p.textContent('#articleSpeed')), 'speed toggles to 快讀');
    await p.click('#articleStart'); await sleep(2600);
    s = await st(p);
    ok(s.art && s.art.n === 10 && s.arc && !(await p.isVisible('#articleText')), 'start closes the panel and shows the curve', s.art && [s.art.n, s.arc]);
    ok(/你的文章/.test(s.caption) && /第 \d+／10 句/.test(s.caption) && s.demo === '停止示範', 'the caption counts sentences', s.caption);
    ok(['平穩', '徘徊', '層遞', '急促', '頓挫'].includes(await p.textContent('#sRhythm')), 'the status line shows the sentence rhythm', await p.textContent('#sRhythm'));
    await sleep(5000);
    s = await st(p);
    ok(s.line.length > 0 && s.tags.length > 0 && s.chars > 20, 'subtitles are written and words fly into the bouquet', [s.line, s.tags.slice(0, 4), s.chars]);
    await p.screenshot({ path: out + 'article-playing.png' });
    const labels = new Set(); let lowest = 1, highest = -1;
    for (let i = 0; i < 90; i++) { await sleep(500); s = await st(p); if (!s.art || s.art.done) break; if (s.eco.label) labels.add(s.eco.label); lowest = Math.min(lowest, s.eco.vitality); highest = Math.max(highest, s.eco.vitality); }
    ok(s.art && s.art.done, 'the reading finishes', s.art);
    ok(labels.size >= 3 && highest > .4 && lowest < -.3, 'the ecology moved both ways while it was read', [[...labels], highest, lowest]);
    await sleep(5000);
    s = await st(p);
    ok(/起伏 0\.\d\d/.test(s.note) && /→/.test(s.note) && s.art.ready, 'afterwards the note gives the swing and the path', s.note);
    const end = { count: s.count, flowers: s.flowers, tags: s.tags.join() };
    ok(end.count === '159' && end.flowers >= 15, 'the whole piece is in the bouquet', end);
    ok(s.art.bloomed && s.steps === s.planted * 11, 'and it ends in full bloom, once the last characters have landed', [s.art.bloomed, s.steps, s.planted]);
    ok(new Set(s.looks).size >= 5, 'in flowers of several species', [...new Set(s.looks)]);
    const full = s.steps;
    await p.evaluate(() => window.__kf.arcView(9)); await sleep(400);
    s = await st(p);
    ok(s.art.view === 9 && s.planted === end.flowers && s.steps < full, 'the last sentence, looked back at, is its own bouquet from before the bloom', [s.steps, full]);
    await p.evaluate(() => window.__kf.arcView(9)); await sleep(300);
    await p.screenshot({ path: out + 'article-done.png' });
    // look back: click the sixth point, then arrow keys
    const box = await p.locator('#arc').boundingBox();
    const xOf = (i) => box.x + 12 + (box.width - 24) * i / 9;
    await p.mouse.click(xOf(5), box.y + box.height / 2); await sleep(3200);
    s = await st(p);
    ok(s.art.view === 5 && s.eco.wilt > .4 && /第 6 句/.test(s.note), 'a click on the curve goes back to that sentence, wilted', [s.art.view, s.eco.label, s.eco.wilt, s.note]);
    ok(s.count === '105' && s.flowers === 14 && s.flowers < end.flowers && !s.tags.includes('開花'), 'with the flowers and the words it had by then', [s.count, s.flowers, s.tags]);
    await p.screenshot({ path: out + 'article-back-low.png' });
    await p.keyboard.press('ArrowLeft'); await p.keyboard.press('ArrowLeft'); await p.keyboard.press('ArrowLeft'); await p.keyboard.press('ArrowLeft'); await sleep(3200);
    s = await st(p);
    ok(s.art.view === 1 && s.eco.flourish > .5, 'arrow keys walk the sentences; the second one flourishes', [s.art.view, s.eco.label, s.eco.flourish]);
    ok(s.count === '46' && s.flowers === 9 && s.tags.join() === '茶,開心,結婚', 'as a bouquet of nine flowers', [s.count, s.flowers, s.tags]);
    await p.screenshot({ path: out + 'article-back-high.png' });
    // the saved picture carries the curve
    await p.click('#export'); await sleep(200);
    const dl = p.waitForEvent('download', { timeout: 8000 }).catch(() => null);
    await p.click('#png'); const file = await dl; await sleep(300);
    ok(await p.locator('#preview img, .preview img').count() > 0 || !!file, 'the picture can be saved', file && file.suggestedFilename());
    if (file) await file.saveAs(out + 'article-export.png');
    await p.click('#close'); await sleep(200);
    await p.focus('#arc'); await p.keyboard.press('Escape'); await sleep(300);
    s = await st(p);
    ok(s.art && s.art.view === null, 'Escape returns to the end', s.art && s.art.view);
    ok(s.count === end.count && s.flowers === end.flowers && s.tags.join() === end.tags, 'and the bouquet of the end is back', [s.count, s.flowers]);
    // nothing of the article is kept
    const kept = await p.evaluate(() => JSON.stringify(Object.entries(localStorage)) + JSON.stringify(window.__kf.saved()));
    ok(!/結婚|陽光很好|窗邊/.test(kept), 'no word of the article is in storage', kept.length);
    // typing takes the table back
    await p.click('canvas', { position: { x: 640, y: 120 } });
    await p.keyboard.type('a'); await sleep(400);
    s = await st(p);
    ok(!s.art && !s.arc, 'a typed key closes the reading', [s.art, s.arc]);
    await ctx.close(); }

  // 2. English, ordinary speed for a while, then 重新播種
  { const ctx = await b.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 1 });
    const p = await open(ctx, base);
    const read = await p.evaluate((t) => { const a = window.__kf.analyze(t); return { n: a.sentences.length, kinds: a.sentences.map((x) => x.name), feel: a.sentences.map((x) => x.feel), swing: a.swing, path: a.path }; }, EN);
    ok(read.n === 7 && Math.min(...read.feel) < 0 && Math.max(...read.feel) > 0, 'an English piece is split and swings both ways', read);
    await p.evaluate((t) => window.__kf.article(t, false), EN); await sleep(9000);
    let s = await st(p);
    ok(s.art && !s.art.done && s.art.at >= 0 && s.line.length > 0, 'at ordinary speed it is still reading after nine seconds', [s.art && s.art.at, s.line]);
    await p.click('#reset').catch(() => {}); await sleep(600);
    s = await st(p);
    ok(!s.art && !s.arc, '重新播種 ends the reading', [s.art, s.arc]);
    await ctx.close(); }

  // 3. phone, and reduced motion
  { const ctx = await b.newContext({ ...devices['iPhone 13'] });
    const p = await open(ctx, base);
    await p.evaluate((t) => window.__kf.article(t, true), ZH); await sleep(7000);
    const r = await p.evaluate(() => { const q = (x) => document.getElementById(x).getBoundingClientRect(); const a = q('arcWrap'), bar = q('bottomBar'), sub = q('recital'); return { arc: [a.top, a.bottom, a.left, a.right], bar: [bar.top, bar.bottom], sub: [sub.top, sub.bottom], w: innerWidth, h: innerHeight }; });
    ok(r.arc[1] <= r.bar[0] + 1 && r.arc[2] >= 0 && r.arc[3] <= r.w, 'on a phone the curve sits above the bottom bar, inside the screen', r);
    ok(r.sub[1] <= r.arc[0] + 1 || r.sub[0] >= r.arc[1] - 1, 'and the subtitles do not cover it', r);
    await p.screenshot({ path: out + 'article-phone.png' });
    const s = await done(p);
    ok(s && s.done, 'it finishes on a phone', s);
    await ctx.close(); }
  { const ctx = await b.newContext({ viewport: { width: 1000, height: 700 }, reducedMotion: 'reduce' });
    const p = await open(ctx, base);
    await p.evaluate((t) => window.__kf.article(t, true), ZH);
    const s = await done(p);
    ok(s && s.done && s.n === 10, 'with reduced motion it still reads to the end', s);
    // chosen while the last characters are still falling: honoured once they land
    await p.evaluate(() => window.__kf.arcView(5)); await sleep(4000);
    const e = (await st(p)).eco;
    ok(e.wilt > .4, 'and looking back changes the ecology at once', [e.label, e.wilt]);
    ok((await st(p)).flowers === 14, 'and the bouquet with it', (await st(p)).flowers);
    await ctx.close(); }

  console.log('console errors', JSON.stringify(errs));
  console.log('fails', fails + (errs.length ? 1 : 0));
  await b.close();
  process.exit(fails || errs.length ? 1 : 0);
})();
