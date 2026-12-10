// A bar button pressed with the mouse must not swallow the next space: typing goes to the bouquet.
// usage: node focus-test.js <baseUrl>
const { chromium } = require('playwright');
const base = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (cond, label, extra) => { console.log((cond ? 'PASS ' : 'FAIL ') + label + (extra !== undefined ? ' | ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : '')); if (!cond) fails++; };
(async () => {
  const b = await chromium.launch();
  const errs = [];
  const p = await (await b.newContext({ viewport: { width: 1280, height: 760 } })).newPage();
  p.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 200)));
  p.on('pageerror', (e) => errs.push('PAGEERR ' + String(e).slice(0, 300)));
  await p.goto(base); await sleep(1500); await p.evaluate(() => window.__kf.solo()); await sleep(300);
  const st = () => p.evaluate(() => { const s = window.__kf.state(); const a = document.activeElement;
    return { yaw: s.yaw, typed: s.typed, focus: a && (a.id || a.tagName), panel: s.overlay, demo: !!s.demo, pace: document.getElementById('pace').textContent, sound: document.getElementById('sound').textContent }; });

  // 1. 重新播種 with the mouse, then a sentence with spaces in it
  await p.click('canvas', { position: { x: 640, y: 120 } });
  await p.keyboard.type('warm light', { delay: 30 }); await sleep(2500);
  await p.click('#reset'); await sleep(300);
  let s = await st();
  ok(s.typed === 0 && s.focus !== 'reset', 'after 重新播種 the button does not keep the focus', s.focus);
  await p.keyboard.type('a quiet day', { delay: 40 }); await sleep(2500);
  const turned = (await st()).yaw;
  await p.keyboard.press('Space'); await p.keyboard.press('Enter'); await sleep(300);
  s = await st();
  ok(s.typed === 13, 'spaces and Enter fall into the bouquet instead of reseeding it', s.typed);
  ok(s.yaw >= turned, 'and the turn of the flowers is kept', [turned, s.yaw]);

  // 2. the toggles: one press with the mouse, then space does not press them again
  for (const id of ['pace', 'sound']) {
    await p.click('#' + id); await sleep(200);
    const before = await st();
    await p.keyboard.press('Space'); await sleep(200);
    s = await st();
    ok(s[id] === before[id] && s.typed === before.typed + 1, id + ' is not toggled again by space', [before[id], s[id], s.typed]);
    await p.click('#' + id); await sleep(200);
  }

  // 3. the panels: opened and closed with the mouse, then space does not reopen them
  for (const id of ['meaning', 'export', 'demo']) {
    await p.click('#' + id); await sleep(300);
    ok((await st()).panel, id + ' opens its panel');
    await p.click('#close'); await sleep(300);
    const before = await st();
    await p.keyboard.press('Space'); await sleep(300);
    s = await st();
    ok(!s.panel && s.typed === before.typed + 1, 'after closing ' + id + ', space goes to the bouquet', [s.panel, s.focus, s.typed]);
  }

  // 4. reached with the keyboard, a button still answers to space
  await p.focus('#pace');
  const was = (await st()).pace;
  const typedBefore = (await st()).typed;
  await p.keyboard.press('Space'); await sleep(200);
  s = await st();
  ok(s.pace !== was && s.typed === typedBefore && s.focus === 'pace', 'a button focused from the keyboard is pressed by space and keeps the focus', [was, s.pace, s.focus]);
  await p.keyboard.press('Space'); await sleep(200);
  await p.focus('#meaning'); await p.keyboard.press('Enter'); await sleep(300);
  ok((await st()).panel, 'Enter opens a panel from the keyboard');
  await p.keyboard.press('Escape'); await sleep(300);
  s = await st();
  ok(!s.panel && s.focus === 'meaning', 'and closing it returns the focus to its button', s.focus);

  console.log('errors', JSON.stringify(errs));
  console.log('fails', fails + (errs.length ? 1 : 0));
  await b.close();
  process.exit(fails || errs.length ? 1 : 0);
})();
