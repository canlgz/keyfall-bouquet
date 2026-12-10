require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
// Composing line and blanks in scenes. usage: node ime-test.js [baseUrl] [tag]
const { chromium } = require('playwright');
const base = process.argv[2] || 'http://localhost:8769/index.html?transport=local';
const tag = process.argv[3] || 'a';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = __dirname + '/shots/';
let fails = 0;
const ok = (cond, label, extra) => { console.log((cond ? 'PASS ' : 'FAIL ') + label + (extra !== undefined ? ' | ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : '')); if (!cond) fails++; };
(async () => {
  const b = await chromium.launch();
  const errs = [];
  const open = async (url, viewport = { width: 1280, height: 760 }, dsf = 2) => {
    const ctx = await b.newContext({ viewport, deviceScaleFactor: dsf });
    const p = await ctx.newPage();
    p.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 200)));
    p.on('pageerror', (e) => errs.push('PAGEERR ' + String(e).slice(0, 300)));
    await p.goto(url); await sleep(1800);
    const cdp = await ctx.newCDPSession(p);
    return { p, cdp };
  };
  const ime = (p) => p.evaluate(() => { const e = document.getElementById('ime'), t = document.getElementById('imeText'), k = document.getElementById('kb'); const r = t.getBoundingClientRect(), kr = k.getBoundingClientRect(); return { on: e.classList.contains('on'), text: t.textContent, note: document.getElementById('imeNote').textContent, x: r.left, y: r.top, w: r.width, bottom: r.bottom, kb: [kr.left, kr.top], active: document.activeElement && document.activeElement.id }; });
  const st = (p) => p.evaluate(() => { const s = window.__kf.state(); return { typed: s.typed, tags: s.tags.map((t) => t.word), scenes: s.scenes, focus: s.focus, mode: s.mp && s.mp.mode }; });
  const compose = async (cdp, steps, gap = 110) => { for (const t of steps) { await cdp.send('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length }); await sleep(gap); } };

  // 1. solo, above the bouquet
  { const { p, cdp } = await open(base);
    await p.evaluate(() => window.__kf.solo()); await sleep(400);
    await p.evaluate(() => document.getElementById('kb').focus());
    const before = await st(p);
    await compose(cdp, ['ㄋ', 'ㄋㄧ', 'ㄋㄧˇ', '你', '你ㄏ', '你ㄏㄠ', '你ㄏㄠˇ', '你好']);
    let a = await ime(p);
    ok(a.on && a.text === '你好' && /組字中/.test(a.note) && /花/.test(a.note), 'the composing line shows what is being put together', a);
    ok(a.y > 40 && a.y < 240 && Math.abs(a.x + a.w / 2 - 640) < 40, 'it sits above the bouquet, centred', [a.x, a.y, a.w]);
    ok(a.kb[1] >= a.bottom - 2 && a.kb[1] < a.bottom + 24 && Math.abs(a.kb[0] - 640) < 60, 'the hidden field (candidate window) is just under it', a.kb);
    ok((await st(p)).typed === before.typed, 'nothing falls while composing', (await st(p)).typed);
    await compose(cdp, ['你好ㄇ', '你好ㄇㄚ', '你好嗎']);
    await p.screenshot({ path: out + tag + '-compose.png' });
    await cdp.send('Input.insertText', { text: '你好嗎' }); await sleep(90);
    await p.screenshot({ path: out + tag + '-commit.png' });
    a = await ime(p); let s = await st(p);
    ok(!a.on && a.text === '', 'the line disappears once the characters are chosen', a);
    ok(s.typed === before.typed + 3, 'the chosen characters fall', [before.typed, s.typed]);
    await compose(cdp, ['ㄇ', 'ㄇㄚ']); await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 }); await sleep(150);
    a = await ime(p); const s2 = await st(p);
    ok(!a.on && s2.typed === s.typed, 'a cancelled composition leaves nothing', [a.on, s2.typed]);
    // rescue: a button has the focus when an input-method key arrives
    await p.evaluate(() => { document.getElementById('sound').focus(); const e = new KeyboardEvent('keydown', { key: 'Process', keyCode: 229, bubbles: true }); document.getElementById('sound').dispatchEvent(e); });
    ok((await ime(p)).active === 'kb', 'an input-method key moves the focus to the hidden field', (await ime(p)).active);

    // 2. scene: blanks between English words
    await p.evaluate(() => window.__kf.scene('moon', 3)); await sleep(300);
    const line = 'the moon rises over the silent river, and I remember ';
    for (const c of line) { await p.evaluate((ch) => window.__kf.feed(ch), c); await sleep(25); }
    await sleep(500); s = await st(p);
    const letters = line.replace(/[^a-zA-Z]/g, '').length, blanks = line.trim().split(/\s+/).length;
    ok(s.scenes[0] && s.scenes[0].n === letters + blanks, 'the scene keeps one blank after each word', [s.scenes[0] && s.scenes[0].n, letters, blanks]);
    // composing while a scene has the focus
    await p.evaluate(() => document.getElementById('kb').focus());
    await compose(cdp, ['ㄩ', 'ㄩㄝ', 'ㄩㄝˋ', '月', '月ㄌ', '月ㄌㄧㄤ', '月亮']);
    a = await ime(p); const rect = (await st(p)).scenes[0].rect; // the table turns: measure the object now, not before composing
    ok(a.on && a.text === '月亮' && /寫進「月燈」/.test(a.note), 'with a scene in focus the note names the scene', a.note);
    ok(a.x >= rect.x - 12 && a.x <= rect.x + rect.w + 12 && a.y >= rect.y - 6 && a.y <= rect.y + rect.h + 16, 'and the line sits just under the scene', [a.x, a.bottom, rect]);
    await p.screenshot({ path: out + tag + '-scene-compose.png' });
    await cdp.send('Input.insertText', { text: '月亮' }); await sleep(400);
    const s3 = await st(p);
    ok(s3.scenes[0].n === s.scenes[0].n + 2 && !(await ime(p)).on, 'the chosen characters are written into the scene', [s.scenes[0].n, s3.scenes[0].n]);
    await p.screenshot({ path: out + tag + '-scene-after.png' });
    await p.context().close(); }

  // 3. a seat in a room
  { const { p, cdp } = await open(base + '#r-ime' + Math.floor(Math.random() * 1e6));
    await p.evaluate(() => window.__kf.join(0, '阿明').then(() => 'ok', (e) => 'ERR ' + e.message));
    for (let k = 0; k < 30; k++) { await sleep(300); if ((await st(p)).mode === 'seat') break; }
    await p.evaluate(() => document.getElementById('kb').focus());
    const before = await st(p);
    await compose(cdp, ['ㄏ', 'ㄏㄨㄚ', '花', '花ㄩㄢˊ', '花園']);
    const a = await ime(p);
    ok(a.on && a.text === '花園' && a.y > 60, 'in a room the line shows below the seats', [a.y, a.note]);
    await p.screenshot({ path: out + tag + '-room-compose.png' });
    await cdp.send('Input.insertText', { text: '花園' }); await sleep(150);
    await p.screenshot({ path: out + tag + '-room-commit.png' });
    await sleep(2600);
    const s = await st(p);
    ok(s.typed === before.typed + 2, 'the characters reach the room bouquet', [before.typed, s.typed, s.tags]);
    await p.context().close(); }

  // 4. phone
  { const { p, cdp } = await open(base, { width: 390, height: 844 }, 3);
    await p.evaluate(() => window.__kf.solo()); await sleep(400);
    await p.evaluate(() => document.getElementById('kb').focus());
    await compose(cdp, ['ㄒ', 'ㄒㄧㄤˇ', '想', '想ㄋㄧㄢˋ', '想念', '想念ㄋㄧˇ', '想念你']);
    const a = await ime(p);
    ok(a.on && a.x >= 6 && a.x + a.w <= 384, 'on a phone the line stays inside the screen', [a.x, a.w]);
    await p.screenshot({ path: out + tag + '-phone-compose.png' });
    await cdp.send('Input.insertText', { text: '想念你' }); await sleep(120);
    await p.screenshot({ path: out + tag + '-phone-commit.png' });
    await p.context().close(); }
  console.log('errors', JSON.stringify(errs), '| fails', fails);
  await b.close();
})();
