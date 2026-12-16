// Run node tools/build-lexicon.js before node src/build.js.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function build(source, rows) {
  const marker = /(\/\* LEXICON_2_BEGIN [^\n]*?\*\/\n)[\s\S]*?(  \/\* LEXICON_2_END \*\/)/g;
  if (source.match(marker)?.length !== 1) throw Error('Expected one LEXICON_2 block');
  // Use the page's first edition, including neutral words, modifiers and aliases.
  const start = source.indexOf('  const discoveries = '), end = source.indexOf('  const englishPairs = ');
  if (start < 0 || end <= start) throw Error('Missing first edition');
  const {known, delays, simplify, FEELINGS} = vm.runInNewContext(source.slice(start,end).replace(marker,'') + `
    ({simplify, FEELINGS, known: w => zhTable.has(w) || wordReadings.has(w) || soloWords.has(w) ||
      tagDictionary.has(w) || !!wordReadings.get(evaluateRun(w)?.base) || functionWords.has(w) || enNeg.test(w) || enSoftNeg.test(w) ||
      enEmphasis.test(w) || enConcede.test(w) || enPivot.test(w),
      // The reader waits for the next character while a longer word is possible.
      delays: w => Array.from(w).some((_,i) => i && wordReadings.has(zhTable.get(w.slice(0,i))?.base) && !zhPrefixes.has(w.slice(0,i)))})`);
  if (!Array.isArray(rows)) throw Error('Expected an array');
  const integer = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
  const seen = new Set();
  const entries = rows.map(({w,v,a,c,f}, i) => {
    if (typeof w !== 'string' || !/^(?:\p{Script=Han}{2,4}|[a-z]{3,14})$/u.test(w)) throw Error('Invalid word at row ' + (i+1));
    const alias = simplify(w);
    if (known(w) || known(alias)) throw Error('Already in the first edition: ' + w);
    if (delays(w) || delays(alias)) throw Error('Would hold back an existing word: ' + w);
    if (seen.has(alias)) throw Error('Duplicate word: ' + w);
    if (i && rows[i-1].w > w) throw Error('Out of order: ' + w);
    seen.add(alias);
    if (!integer(v,-2,2) || !integer(a,0,2) || !integer(c,0,7) || !integer(f,1,10) ||
        FEELINGS[f].sign * v < 0 || (!v && !a)) throw Error('Invalid reading: ' + w);
    return w + ':' + ((v+2)*3+a).toString(36) + c + f.toString(36);
  });
  return source.replace(marker, '$1  const LEXICON_2 = "' + entries.join('|') + '";\n$2');
}

if (require.main === module) {
  const file = path.join(__dirname, '../src/keyfall-bouquet.html');
  const source = fs.readFileSync(file, 'utf8');
  const result = build(source, JSON.parse(fs.readFileSync(path.join(__dirname, 'lexicon-2.json'), 'utf8')));
  if (source !== result) fs.writeFileSync(file, result);
}
module.exports = build;
