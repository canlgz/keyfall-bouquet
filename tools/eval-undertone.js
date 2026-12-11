// Measures how well the page's prompt reads the feeling under the words, against a golden set.
//   OPENAI_API_KEY=sk-... node tools/eval-undertone.js [model] [cases.json]
// Each case is [name, sentences of the paragraph before, fragments, expected]; expected.f lists the
// undertone types accepted for each fragment, expected.gap the least gap where one is expected,
// expected.plain marks fragments that say what they mean (any gap of 2 or more is a misreading),
// expected.open the fragments left open, expected.revise that an earlier sentence should be re-read.
// Not part of the test suite: it calls the network. Rerun it whenever LLM_SYSTEM changes.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const src = fs.readFileSync(path.join(__dirname, '../src/keyfall-bouquet.html'), 'utf8');
const SYSTEM = src.match(/const LLM_SYSTEM = `([\s\S]*?)`;/)[1];
const block = src.slice(src.indexOf('  const LLM_FEEL = '), src.indexOf('  const LLM_SYSTEM = '));
const { LLM_SCHEMA: SCHEMA } = new Function(block + '\nreturn {LLM_SCHEMA};')();
const model = process.argv[2] || src.match(/const LLM_MODEL = '([^']+)'/)[1];
const cases = JSON.parse(fs.readFileSync(process.argv[3] || path.join(__dirname, '../tests/undertone-cases.json'), 'utf8'));
const key = process.env.OPENAI_API_KEY || 'proxy-injected';
function ask(earlier, parts) {
  const input = '〔前文〕\n（無）\n\n〔本段先前〕\n' + (earlier.length ? earlier.map((t, i) => 'p' + (i + 1) + '. ' + t).join('\n') : '（無）') +
    '\n\n〔花束〕\n（剛醒來，還沒有記憶）\n\n〔片段〕\n' + parts.map((t, i) => (i + 1) + '. ' + t).join('\n');
  const body = {model, store: false, instructions: SYSTEM, input, max_output_tokens: 400 + 380 * parts.length,
    text: {format: {type: 'json_schema', name: 'reading', strict: true, schema: SCHEMA}}, reasoning: {effort: process.env.EFFORT || 'none'}};
  const t0 = Date.now();
  const out = JSON.parse(execFileSync('curl', ['-sS', '--max-time', '60', 'https://api.openai.com/v1/responses', '-H', 'Content-Type: application/json',
    '-H', 'Authorization: Bearer ' + key, '-d', JSON.stringify(body)], {encoding: 'utf8', maxBuffer: 1e8}));
  if (out.error) throw Error(JSON.stringify(out.error));
  return {data: JSON.parse(out.output.flatMap(o => o.content || []).map(c => c.text).join('')), ms: Date.now() - t0, usage: out.usage || {}};
}
const tally = {type: [0, 0], gap: [0, 0], plain: [0, 0], open: [0, 0], revise: [0, 0], ms: [], input: 0, output: 0};
const pct = ([hit, all]) => all ? (100 * hit / all).toFixed(0) + '% (' + hit + '/' + all + ')' : '—';
for (const [name, earlier, parts, want] of cases) {
  let got;
  try { got = ask(earlier, parts); } catch (error) { console.log('✗ ' + name + ' — ' + String(error.message).slice(0, 160)); continue; }
  const {data, ms, usage} = got;
  tally.ms.push(ms); tally.input += usage.input_tokens || 0; tally.output += usage.output_tokens || 0;
  const notes = [];
  parts.forEach((text, i) => {
    const p = data.parts[i];
    if (!p) { notes.push(i + 1 + ': no part'); return; }
    const okType = !want.f || !want.f[i] || want.f[i].includes(p.f);
    tally.type[1] += want.f && want.f[i] ? 1 : 0; tally.type[0] += want.f && want.f[i] && okType ? 1 : 0;
    if (want.gap && want.gap[i]) { tally.gap[1]++; if (p.gap >= want.gap[i]) tally.gap[0]++; }
    if (want.plain) { tally.plain[1]++; if (p.gap >= 2) tally.plain[0]++; }
    if (want.open && want.open[i] !== undefined) { tally.open[1]++; if (p.open === want.open[i]) tally.open[0]++; }
    notes.push((okType ? '' : '✗') + p.f + ' ' + p.v + '/' + p.a + ' 面' + p.surface.f + p.surface.v + ' 差' + p.gap + ' ' + p.arc + '/' + p.tempo + (p.open ? ' 未完' : '') +
      ' [' + p.words.map(w => w.t + (w.role === '情' ? '' : '〔' + w.role + '〕')).join(' ') + ']');
  });
  if (want.revise) { tally.revise[1]++; if (data.revise.length) tally.revise[0]++; }
  console.log('— ' + name + ' (' + ms + ' ms)\n   ' + notes.join('\n   ') + (data.revise.length ? '\n   revise ' + JSON.stringify(data.revise) : '') + (data.echo ? '\n   「' + data.echo + '」' : ''));
}
const ms = tally.ms.sort((a, b) => a - b);
console.log('\n底層類型命中 ' + pct(tally.type) + '（目標 ≥ 80%）');
console.log('落差偵測 ' + pct(tally.gap) + '（目標 ≥ 70%）');
console.log('單純句被誤判有落差 ' + pct(tally.plain) + '（目標 ≤ 15%）');
console.log('未完判斷 ' + pct(tally.open) + '；回頭改讀 ' + pct(tally.revise));
console.log('延遲中位數 ' + (ms[ms.length >> 1] || 0) + ' ms，最慢 ' + (ms.at(-1) || 0) + ' ms；每題平均輸入 ' + Math.round(tally.input / (ms.length || 1)) + '、輸出 ' + Math.round(tally.output / (ms.length || 1)) + ' tokens');
