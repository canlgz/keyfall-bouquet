require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
// 情感類型與花種: each feeling's words grow its flower, the card and the legend name it, a head turns from one
// species to another, reduced motion skips the turn, and every head model draws without an error.
// usage: node species-test.js <baseUrl>
const { chromium } = require('playwright');
const base = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = __dirname + '/shots/';
let fails = 0;
const ok = (cond, label, extra) => { console.log((cond ? 'PASS ' : 'FAIL ') + label + (extra !== undefined ? ' | ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : '')); if (!cond) fails++; };
const LINES = [['sunflower', '開心 快樂 大笑 歡呼 開心'], ['lotus', '平靜 安靜 寧靜 放鬆 安穩'], ['tulip', '希望 期待 夢想 盼望 相信'],
  ['mum', '思念 回憶 懷念 想念 往事'], ['bell', '難過 悲傷 寂寞 傷心 哭泣'], ['thistle', '生氣 憤怒 討厭 痛恨 生氣'],
  ['dandelion', '害怕 恐懼 焦慮 擔心 害怕'], ['spiderlily', '失去 離別 告別 消失 失去'], ['star', '驚訝 忽然 竟然 意外 驚奇']];
(async () => {
  const b = await chromium.launch();
  const errs = [];
  const open = async (ctx) => {
    const p = await ctx.newPage();
    p.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 200)));
    p.on('pageerror', (e) => errs.push('PAGEERR ' + String(e).slice(0, 300)));
    await p.goto(base); await sleep(1600); await p.evaluate(() => { window.__kf.solo(); window.__kf.reset(7); }); await sleep(400); return p;
  };
  const flowers = (p) => p.evaluate(() => window.__kf.state().flowers.map((f) => ({ id: f.id, kind: f.kind, look: f.look, shown: f.shown, feeling: f.feeling, special: f.special, n: f.sem.n })));

  // 1. every head model, worn by the whole bouquet
  { const ctx = await b.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 });
    const p = await open(ctx);
    const types = await p.evaluate(() => window.__kf.feelings());
    ok(types.length === 10 && new Set(types.map((x) => x.kind)).size === 10, 'ten feelings, ten flowers', types.map((x) => x.name + x.flower).join(' '));
    const kinds = ['rose', 'peony', 'star', 'spray', ...types.map((x) => x.kind).filter((k) => k !== 'rose' && k !== 'star')];
    for (const kind of kinds) {
      const worn = await p.evaluate((k) => window.__kf.wear(k), kind);
      await sleep(350);
      const f = await flowers(p);
      if (!(worn && f.every((x) => x.shown === kind))) ok(false, 'the bouquet wears ' + kind, f.map((x) => x.shown));
      await p.screenshot({ path: out + 'species-' + kind + '.png', clip: { x: 320, y: 40, width: 640, height: 470 } });
    }
    ok(kinds.length === 12, 'twelve head models draw', kinds.join(' '));
    await ctx.close(); }

  // 2. words of a feeling grow its flower
  { const ctx = await b.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 });
    const p = await open(ctx);
    const types = await p.evaluate(() => window.__kf.feelings());
    for (const [kind, line] of LINES) {
      await p.evaluate((t) => { window.__kf.feed(t + ' '); window.__kf.advance(6); }, line); await sleep(500);
      const f = await flowers(p);
      ok(f.some((x) => x.look === kind && x.shown === kind), line.split(' ')[0] + ' … grows a ' + kind, f.filter((x) => x.feeling).map((x) => x.look).join(' '));
    }
    let f = await flowers(p);
    ok(f.slice(0, 5).every((x) => x.look === x.kind && !x.feeling), 'the seeded five, having read nothing, keep their own shapes', f.slice(0, 5).map((x) => x.look));
    ok(f.every((x) => !x.feeling || x.special || x.look === types[x.feeling - 1].kind), 'every read flower wears the species of its feeling');
    await p.screenshot({ path: out + 'species-mixed.png' });
    // the card
    const sun = f.find((x) => x.look === 'sunflower');
    await p.evaluate((i) => window.__kf.card(i), sun.id); await sleep(250);
    let text = await p.evaluate(() => document.getElementById('cardSpecies').textContent);
    ok(/花種 向日葵 · 喜/.test(text), 'the card names the species and the feeling', text);
    await p.screenshot({ path: out + 'species-card.png' });
    await p.evaluate(() => window.__kf.card(0)); await sleep(200);
    text = await p.evaluate(() => document.getElementById('cardSpecies').textContent);
    ok(/還沒讀出情感/.test(text), 'an unread flower says so', text);
    await p.keyboard.press('Escape');
    // the legend
    await p.click('#meaning'); await sleep(300);
    text = await p.evaluate(() => document.getElementById('legendSpecies').textContent);
    ok(types.every((x) => text.includes(x.name + ' ' + x.flower)), 'the legend lists all ten', text);
    await p.evaluate(() => document.getElementById('legendSpecies').scrollIntoView({ block: 'center' })); await sleep(200);
    await p.screenshot({ path: out + 'species-legend.png' });
    await p.click('#close'); await sleep(200);
    // a reload keeps the species
    await p.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    const before = (await flowers(p)).map((x) => [x.id, x.special ? x.kind : x.look]);
    const kept = await p.evaluate(() => localStorage.getItem('keyfall.shape.v1') || '');
    ok(kept.length > 100 && !/開心|難過|sunflower/.test(kept), 'only numbers are kept', kept.length);
    await p.reload(); await sleep(1600); await p.evaluate(() => window.__kf.solo()); await sleep(400);
    const after = (await flowers(p)).map((x) => [x.id, x.look]);
    ok(JSON.stringify(after) === JSON.stringify(before), 'after a reload every flower is the species it was', after.map((x) => x[1]).join(' '));
    await ctx.close(); }

  // 3. a head that reads another feeling turns into its flower; with reduced motion it simply is
  for (const reduced of [false, true]) {
    const ctx = await b.newContext({ viewport: { width: 1280, height: 760 }, reducedMotion: reduced ? 'reduce' : 'no-preference' });
    const p = await open(ctx);
    await p.evaluate(() => window.__kf.feed('開心 ')); await sleep(2600);
    let f = await flowers(p);
    const id = (f.find((x) => x.feeling === 1) || {}).id;
    ok(id !== undefined && f[id].look === 'sunflower', (reduced ? 'reduced motion: ' : '') + 'one joyful word makes a sunflower', f.map((x) => x.look).join(' '));
    await p.evaluate(() => window.__kf.feed('難過 悲傷 '));
    let turning = 0, became = '';
    for (let i = 0; i < 80; i++) {
      await sleep(50);
      f = await flowers(p);
      const x = f[id];
      if (x && x.look !== x.shown) turning++;
      if (x && x.look === 'bell' && x.shown === 'bell') { became = 'bell'; if (i > 40) break; }
    }
    if (became) ok(reduced ? turning === 0 : turning > 0, reduced ? 'reduced motion: the head changes without a turn' : 'the head draws in as a sunflower and comes out as a bell', turning);
    else ok(f.some((x) => x.look === 'bell'), (reduced ? 'reduced motion: ' : '') + 'the sorrow went to another head, which is a bell', f.map((x) => x.look).join(' '));
    await ctx.close();
  }

  console.log('console errors', JSON.stringify(errs));
  console.log('fails', fails + errs.length);
  await b.close();
  process.exit(fails + errs.length ? 1 : 0);
})();
