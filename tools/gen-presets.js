// Reads the demonstration pieces with the model ahead of time and prints the LLM_PRESETS table
// that src/keyfall-bouquet.html carries, so the model mode can be seen without a key.
//   OPENAI_API_KEY=sk-... EFFORT=low node tools/gen-presets.js [model] > presets.json
// One row a written line: [code, [[word, code, role], ...], line of the bouquet, extra]; code is the
// feeling type (base 36), warmth + 2, tension, imagery; extra is the surface type (base 36), surface
// warmth + 2, gap, second feeling (base 36), arc, tempo (x for none), open, then the finer warmth
// and tension as two hex digits each. The prompt and the schema are the page's own.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const src = fs.readFileSync(path.join(__dirname, '../src/keyfall-bouquet.html'), 'utf8');
const SYSTEM = src.match(/const LLM_SYSTEM = `([\s\S]*?)`;/)[1];
const block = src.slice(src.indexOf('  const LLM_FEEL = '), src.indexOf('  const LLM_SYSTEM = '));
const { LLM_FEEL: FEEL, LLM_IMG: IMG, LLM_ARC: ARC, LLM_TEMPO: TEMPO, LLM_SCHEMA: SCHEMA } =
  new Function(block + '\nreturn {LLM_FEEL, LLM_IMG, LLM_ARC, LLM_TEMPO, LLM_SCHEMA};')();
let RECITALS;
eval(src.slice(src.indexOf('const RECITALS'), src.indexOf('const defaults = [...')).replace('const RECITALS', 'RECITALS'));
const model = process.argv[2] || 'gpt-6-luna';
const key = process.env.OPENAI_API_KEY || 'proxy-injected';
function ask(context, earlier, state, parts) {
  const input = '〔前文〕\n' + (context || '（無）') + '\n\n〔本段先前〕\n' + (earlier.length ? earlier.map((t, i) => 'p' + (i + 1) + '. ' + t).join('\n') : '（無）') +
    '\n\n〔花束〕\n' + (state || '（剛醒來，還沒有記憶）') + '\n\n〔片段〕\n（整段一次讀完：請用讀完全段之後的眼光判讀每一句的底層）\n' + parts.map((t, i) => (i + 1) + '. ' + t).join('\n');
  const body = {model, store: false, instructions: SYSTEM, input, max_output_tokens: 600 + 420 * parts.length,
    text: {format: {type: 'json_schema', name: 'reading', strict: true, schema: SCHEMA}}, reasoning: {effort: process.env.EFFORT || 'none'}};
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const out = JSON.parse(execFileSync('curl', ['-sS', '--max-time', '120', 'https://api.openai.com/v1/responses', '-H', 'Content-Type: application/json',
        '-H', 'Authorization: Bearer ' + key, '-d', JSON.stringify(body)], {encoding: 'utf8', maxBuffer: 1e8}));
      if (out.error) throw Error(JSON.stringify(out.error));
      const data = JSON.parse(out.output.flatMap(o => o.content || []).map(c => c.text).join(''));
      if (data.parts.length !== parts.length) throw Error('parts ' + data.parts.length + ' for ' + parts.length);
      return data;
    } catch (error) { process.stderr.write('retry: ' + String(error.message).slice(0, 200) + '\n'); }
  }
  throw Error('no answer');
}
const round = n => Math.sign(n) * Math.round(Math.abs(n));
const v5 = v => Math.max(-2, Math.min(2, round(v / 50))) + 2, a3 = a => Math.max(0, Math.min(2, Math.round(a / 50)));
const type = f => Math.max(0, FEEL.indexOf(f)).toString(36);
const code = x => type(x.f) + v5(x.v) + a3(x.a) + Math.max(0, IMG.indexOf(x.c));
const hex = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
const extra = p => type(p.surface.f) + v5(p.surface.v) + p.gap + type(p.blend) + (ARC.includes(p.arc) ? ARC.indexOf(p.arc) : 'x') +
  (TEMPO.includes(p.tempo) ? TEMPO.indexOf(p.tempo) : 'x') + (p.open ? 1 : 0) + hex((p.v / 50 + 2) * 63.75) + hex(p.a / 50 * 127.5);
const table = {};
for (const piece of RECITALS) {
  if (piece.kind === '亂打' || piece.kind === '注音鍵位') continue;
  const lines = piece.lines.filter(item => typeof item === 'string'), rows = [];
  // A stanza or a paragraph at a time: a rest, or six lines, closes one.
  const groups = [];
  let open = [];
  for (const item of piece.lines) {
    if (typeof item === 'string') { open.push(item); if (open.length === 6) { groups.push(open); open = []; } }
    else if (item.rest && open.length) { groups.push(open); open = []; }
  }
  if (open.length) groups.push(open);
  let at = 0;
  for (const group of groups) {
    const data = ask(lines.slice(Math.max(0, at - 4), at).join('\n').slice(-200), [], at ? '正在聽人抄寫〈' + piece.title + '〉' : '剛醒來，有人開始抄寫〈' + piece.title + '〉', group);
    group.forEach((text, i) => {
      const part = data.parts[i], lower = text.toLowerCase();
      const words = part.words.filter(w => w.t && lower.includes(w.t.toLowerCase()) && (w.f !== '無' || w.v || w.a))
        .map(w => w.role && w.role !== '情' ? [w.t, code(w), w.role] : [w.t, code(w)]);
      const row = [code(part), words];
      const blank = part.f === '無' && !part.v && !part.a;
      if (i + 1 === group.length && data.echo) row.push(data.echo);
      // A line that ends on a full stop is not left open, whatever the model says.
      if (/[。！？!?.…」』”"）)]\s*$/.test(text.trim())) part.open = false;
      if (!blank) { if (row.length === 2) row.push(''); row.push(extra(part)); }
      rows.push(row);
    });
    at += group.length;
    process.stderr.write(piece.id + ' ' + at + '/' + lines.length + '\n');
  }
  table[piece.id] = rows;
}
process.stdout.write(JSON.stringify(table));
