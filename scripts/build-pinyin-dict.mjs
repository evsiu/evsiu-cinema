// Builds web/src/components/ime/pinyin-dict.json for the TV keyboard's Chinese (pinyin) input.
// Source data comes from the npm package "hanzi" (MIT code). Get it with `npm pack hanzi@4.1.2` and untar it, then run:
//   node scripts/build-pinyin-dict.mjs <path to hanzi/package/lib/data>
// - characters: the Table of General Standard Chinese Characters ranked by the Junda corpus (charfreq.txt)
// - words: SUBTLEX-CH film/TV subtitle word frequencies (wordfreq.txt), the most frequent 2-4 character words
// - readings and Traditional forms: CC-CEDICT (CC BY-SA 4.0, https://cc-cedict.org; MDBG and contributors)
// Output: { c: { syllable: "simplified chars by frequency" }, w: { "pinyinwithoutspaces": ["simp|trad", ...] }, t: "simp->trad pairs for single chars" }
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) throw new Error('usage: node scripts/build-pinyin-dict.mjs <hanzi/package/lib/data>');
const body = (f) => { const s = readFileSync(join(dir, f), 'utf8'); return s.slice(s.indexOf('`') + 1, s.lastIndexOf('`')); };
const plain = (p) => p.toLowerCase().replace(/[0-9]/g, '').replace(/u:/g, 'v').replace(/ü/g, 'v');

// CC-CEDICT: trad simp [pin1 yin1] /gloss/
const ced = new Map(); // simp -> { trad, py[] }
for (const line of body('cedict_ts.u8.js').split('\n')) {
  const m = /^(\S+) (\S+) \[([^\]]+)\]/.exec(line);
  if (!m) continue;
  const [, trad, simp, py] = m;
  if (/[A-Za-z0-9·，]/.test(simp)) continue;
  const e = ced.get(simp) ?? { trad, py: [] };
  const p = py.split(' ').map(plain);
  if (p.length === [...simp].length) e.py.push(p);
  if (!ced.has(simp)) ced.set(simp, e);
}

// characters, by frequency, under each reading
const c = {};
const t = {};
for (const line of body('charfreq.txt.js').split('\n')) {
  const f = line.split('\t');
  const ch = f[1];
  if (!ch || !f[4]) continue;
  for (const r of new Set(f[4].split('/').map(plain).filter(Boolean))) c[r] = (c[r] ?? '') + ch;
  const tr = ced.get(ch)?.trad;
  if (tr && tr !== ch) t[ch] = tr;
}

// words (2-4 characters), by subtitle frequency
const w = {};
let n = 0;
for (const line of body('wordfreq.txt.js').split('\n')) {
  const [word] = line.split('\t');
  const len = [...(word ?? '')].length;
  if (len < 2 || len > 4) continue;
  const e = ced.get(word);
  if (!e || !e.py.length) continue;
  const key = e.py[0].join('');
  const v = e.trad !== word ? `${word}|${e.trad}` : word;
  (w[key] ??= []).push(v);
  if (++n >= 12000) break;
}
mkdirSync('web/src/components/ime', { recursive: true });
writeFileSync('web/src/components/ime/pinyin-dict.json', JSON.stringify({ c, w, t: Object.entries(t).map(([a, b]) => a + b).join('') }));
console.log(`syllables ${Object.keys(c).length}, words ${n}, traditional pairs ${Object.keys(t).length}`);
