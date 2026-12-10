#!/usr/bin/env python3
"""Generate the zhuyin tables embedded in src/keyfall-bouquet.html.

The page decodes zhuyin that was typed with the keyboard left in English
(su3cl3 for 你好). It needs three tables, all written as Daqian key strings:

  ZY_SYLLABLES  every syllable Mandarin has, without tone
  ZY_CHARS      one everyday character for each syllable and tone
  ZY_READ       the readings of every character the word table uses

Run it only when ZH_WORDS changes:

  pip install pypinyin opencc-python-reimplemented
  python3 tools/gen-zhuyin.py [path/to/jieba/dict.txt]

The optional word-frequency file (jieba's dict.txt) decides which homophone is
the everyday one. Without it the tables are still valid but the choice among
homophones is arbitrary, so pass it when regenerating for a release.
"""
import re, sys, collections, pathlib
from pypinyin import pinyin, lazy_pinyin, Style
from opencc import OpenCC

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / 'src' / 'keyfall-bouquet.html'
KEYS = dict(zip('ㄅㄆㄇㄈㄉㄊㄋㄌㄍㄎㄏㄐㄑㄒㄓㄔㄕㄖㄗㄘㄙㄧㄨㄩㄚㄛㄜㄝㄞㄟㄠㄡㄢㄣㄤㄥㄦ',
                '1qaz2wsxedcrfv5tgbyhnujm8ik,9ol.0p;/-'))
TONES = {'ˊ': '6', 'ˇ': '3', 'ˋ': '4', '˙': '7'}
t2s = OpenCC('t2s')

def keyed(bopomofo):
    """ㄋㄧˇ -> su3; first tone is written '='."""
    tone, out = '=', ''
    for ch in bopomofo:
        if ch in TONES: tone = TONES[ch]
        elif ch in KEYS: out += KEYS[ch]
        else: return None
    return out + tone if out else None

def readings_of(word):
    simple = t2s.convert(word)
    if len(simple) != len(word): simple = word
    return [keyed(s) for s in lazy_pinyin(simple, style=Style.BOPOMOFO, errors=lambda x: [''] * len(x))]

src = SRC.read_text(encoding='utf8')
words = [e.split(':') for e in re.search(r'const ZH_WORDS = "([^"]+)"', src).group(1).split('|')]
extra = re.search(r"for \(const \[word, v, a, c\] of \[(.*?)\]\) if", src, re.S).group(1)
roles = re.search(r"for \(const \[role, words\] of Object\.entries\(\{(.*?)\}\)\)", src, re.S).group(1)
table = collections.OrderedDict()
for w, code in words: table[w] = code
for w in re.findall(r"\['([^']+)'", extra): table.setdefault(w, 'xx')
for line in re.findall(r"'([^']+)'", roles):
    for w in line.split(): table.setdefault(w, 'role')

freq = collections.Counter(); wordfreq = {}
if len(sys.argv) > 1:
    for line in open(sys.argv[1], encoding='utf8'):
        parts = line.split()
        if len(parts) < 2 or not parts[1].isdigit(): continue
        wordfreq[parts[0]] = int(parts[1])
        for ch in parts[0]: freq[ch] += int(parts[1])
rank = lambda ch: freq.get(t2s.convert(ch), 0)

# Readings Taiwan types that the mainland standard does not list first.
LOCAL = {'垃': 'xk4', '圾': 'nk4', '和': 'c04', '誰': 'go6', '血': 'vu,3', '熟': 'g.6', '液': 'u4',
         '攜': 'vu=', '蝸': 'ej8=', '括': 'ej8=', '期': 'fu6', '微': 'jo6', '危': 'jo6', '惜': 'vu6',
         '息': 'vu6', '寂': 'ru6', '擊': 'ru6', '究': 'ru.4', '質': '56', '暫': '504', '擁': 'm/3'}

read = collections.defaultdict(list)
def add(ch, r):
    if r and r not in read[ch]: read[ch].append(r)
for w in table:
    rs = readings_of(w)
    for ch, r in zip(w, rs): add(ch, r)
for ch in list(read):
    for alt in pinyin(ch, style=Style.BOPOMOFO, heteronym=False)[0]: add(ch, keyed(alt))
for ch, r in LOCAL.items():
    if ch in read: add(ch, r)

# Everyday characters: the 5,401 of Big5 level one.
common = []
for hi in range(0xA4, 0xC7):
    for lo in list(range(0x40, 0x7F)) + list(range(0xA1, 0xFF)):
        try: ch = bytes([hi, lo]).decode('big5')
        except UnicodeDecodeError: continue
        if '一' <= ch <= '鿿': common.append(ch)
syll = set(); best = {}
uses = collections.Counter(ch for w in table for ch in w)
single = {w for w in table if len(w) == 1}
cands = collections.defaultdict(list)
for ch in common:
    r = keyed(pinyin(ch, style=Style.BOPOMOFO, heteronym=False)[0][0])
    if not r: continue
    cands[r].append(ch)
for ch, r in LOCAL.items(): cands[r].append(ch)
for ch in read:
    for r in read[ch]:
        syll.add(r[:-1])
        if ch in single and ch not in cands[r]: cands[r].append(ch)
for r, chars in cands.items():
    syll.add(r[:-1])
    # Characters that share a simplified form tie on frequency; the one this table uses more wins.
    chars.sort(key=lambda c: (-rank(c), -uses[c]))
    top = chars[0]
    # A word the table reads wins when it is nearly as common as the commonest homophone.
    for ch in chars[:3]:
        if ch in single and table[ch] not in ('60',) and rank(ch) * 3 >= rank(top): top = ch; break
    best[r] = top
FORCE = {'su3': '你', 'g4': '是', 'ji3': '我', '2k7': '的', 'w8=': '他', 'xk7': '了', 'ao6': '沒', 'ek7': '個',
         'j06': '完', 'y94': '在', 'jo4': '為', '5k4': '這', 's84': '那', 'm4': '遇', 'u=': '一', 'u4': '意',
         'c9=': '嗨', 'xo4': '累', 'z06': '煩', 'a87': '嗎', 'sk7': '呢', '187': '吧', '87': '啊'}
best.update(FORCE)
for r in best: syll.add(r[:-1])

# Words that sound exactly like a commoner word are left to that word.
groups = collections.defaultdict(list)
for w in table:
    if len(w) < 2: continue
    rs = readings_of(w)
    if all(rs): groups[' '.join(rs)].append(w)
shadow = []
wf = lambda w: wordfreq.get(t2s.convert(w), 0)
for key, ws in groups.items():
    if len(ws) < 2: continue
    # The bouquet listens for feeling: a homophone it can read comes before a commoner one it cannot.
    ws.sort(key=lambda w: (table[w] in ('60', 'role'), -wf(w)))
    shadow += ws[1:]

out = []
out.append('  const ZY_SYLLABLES = "' + ' '.join(sorted(syll)) + '";')
out.append('  const ZY_CHARS = "' + ''.join(r + best[r] for r in sorted(best)) + '";')
out.append('  const ZY_READ = "' + ''.join(ch + ''.join(read[ch]) for ch in read) + '";')
out.append('  const ZY_SHADOW = "' + ' '.join(shadow) + '";')
block = '\n'.join(out)
assert '"' not in block.replace('= "', '').replace('";', '') and '\\' not in block
marker = re.compile(r'  /\* zhuyin tables: generated by tools/gen-zhuyin\.py \*/\n(?:.*?\n)?  /\* end zhuyin tables \*/', re.S)
wrapped = '  /* zhuyin tables: generated by tools/gen-zhuyin.py */\n' + block + '\n  /* end zhuyin tables */'
if marker.search(src):
    SRC.write_text(marker.sub(lambda m: wrapped, src), encoding='utf8')
    print('updated', SRC)
else:
    print('marker not found; printing sizes only')
print('syllables', len(syll), 'chars', len(best), 'read', len(read), 'shadow', len(shadow), 'bytes', len(block.encode('utf8')))
if '--show' in sys.argv:
    for r in ['su3', 'cl3', 'ji3', 'g4', '1j4', 'ao6', 'cp3', 'w94', 'xo4', 'vul4', 'dj=', 'dj3', 'wj/4', '94', 'cp4', 'q84', 'y94', 'z06', 'vu3', 'xk4', 'up=', 'vup=', '2k7', 'xk7']:
        print(r, best.get(r), ''.join(cands.get(r, [])[:8]))
    print(shadow[:80])
    for w in ['快樂', '喜歡', '朋友', '垃圾', '寂寞', '星期', '難過', '開心', '不安']: print(w, readings_of(w))
