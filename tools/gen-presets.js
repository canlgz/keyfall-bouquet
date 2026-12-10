// Reads the demonstration pieces with the model ahead of time and prints the LLM_PRESETS table
// that src/keyfall-bouquet.html carries, so the model mode can be seen without a key.
//   OPENAI_API_KEY=sk-... node tools/gen-presets.js [model] > presets.json
// One row a written line: [code, [[word, code], ...], line of the bouquet]; code is the feeling
// type (base 36), warmth + 2, tension, imagery.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const src = fs.readFileSync(path.join(__dirname, '../src/keyfall-bouquet.html'), 'utf8');
const SYSTEM = src.match(/const LLM_SYSTEM = `([\s\S]*?)`;/)[1];
const FEEL = ['無', '喜', '愛', '靜', '望', '念', '哀', '怒', '懼', '失', '驚'];
const IMG = ['無', '水', '光火', '草木', '風空', '身體', '時間', '失去'];
const shape = extra => ({type: 'object', additionalProperties: false, required: [...Object.keys(extra), 'f', 'v', 'a', 'c'],
  properties: {...extra, f: {type: 'string', enum: FEEL}, v: {type: 'integer', minimum: -2, maximum: 2},
    a: {type: 'integer', minimum: 0, maximum: 2}, c: {type: 'string', enum: IMG}}});
const SCHEMA = {type: 'object', additionalProperties: false, required: ['parts', 'whole', 'echo'], properties: {
  parts: {type: 'array', items: shape({words: {type: 'array', items: shape({t: {type: 'string'}})}})}, whole: shape({}), echo: {type: 'string'}}};
let RECITALS;
eval(src.slice(src.indexOf('const RECITALS'), src.indexOf('const defaults = [...')).replace('const RECITALS', 'RECITALS'));
const model = process.argv[2] || 'gpt-6-luna';
const key = process.env.OPENAI_API_KEY || 'proxy-injected';
function ask(context, state, parts) {
  const input = '〔前文〕\n' + (context || '（無）') + '\n\n〔花束〕\n' + (state || '（剛醒來，還沒有記憶）') + '\n\n〔片段〕\n' + parts.map((t, i) => (i + 1) + '. ' + t).join('\n');
  const body = {model, store: false, instructions: SYSTEM, input, max_output_tokens: 400 + 300 * parts.length,
    text: {format: {type: 'json_schema', name: 'reading', strict: true, schema: SCHEMA}}, reasoning: {effort: process.env.EFFORT || 'none'}};
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const out = JSON.parse(execFileSync('curl', ['-sS', '--max-time', '90', 'https://api.openai.com/v1/responses', '-H', 'Content-Type: application/json',
        '-H', 'Authorization: Bearer ' + key, '-d', JSON.stringify(body)], {encoding: 'utf8', maxBuffer: 1e8}));
      if (out.error) throw Error(JSON.stringify(out.error));
      const data = JSON.parse(out.output.flatMap(o => o.content || []).map(c => c.text).join(''));
      if (data.parts.length !== parts.length) throw Error('parts ' + data.parts.length + ' for ' + parts.length);
      return data;
    } catch (error) { process.stderr.write('retry: ' + String(error.message).slice(0, 200) + '\n'); }
  }
  throw Error('no answer');
}
const code = x => (Math.max(0, FEEL.indexOf(x.f))).toString(36) + (x.v + 2) + x.a + Math.max(0, IMG.indexOf(x.c));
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
    const data = ask(lines.slice(Math.max(0, at - 4), at).join('\n').slice(-200), at ? '正在聽人抄寫〈' + piece.title + '〉' : '剛醒來，有人開始抄寫〈' + piece.title + '〉', group);
    group.forEach((text, i) => {
      const part = data.parts[i], lower = text.toLowerCase();
      const words = part.words.filter(w => w.t && lower.includes(w.t.toLowerCase()) && (w.f !== '無' || w.v || w.a)).map(w => [w.t, code(w)]);
      const row = [code(part), words];
      if (i + 1 === group.length && data.echo) row.push(data.echo);
      rows.push(row);
    });
    at += group.length;
    process.stderr.write(piece.id + ' ' + at + '/' + lines.length + '\n');
  }
  table[piece.id] = rows;
}
process.stdout.write(JSON.stringify(table));
