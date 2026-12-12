// Prints how the title colour rule behaves on the collected art (see README.md). npx tsx scripts/colour-audit/report.ts local/colour
import { readFileSync } from 'node:fs';
import { analyseRgba, contentPalette, contrast, hueFill } from '../../web/src/fx/loaderPalette';
const dir = process.argv[2] ?? 'local/colour';
const man = JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8')) as { role: string; name: string; file: string }[];
const smp = new Map((JSON.parse(readFileSync(`${dir}/samples.json`, 'utf8')) as { file: string; s24: number[] }[]).map((s) => [s.file, s]));
const pct = (k: number, n: number) => `${k}/${n} (${((100 * k) / n).toFixed(1)}%)`;
const rows = man.flatMap((it) => {
  const s = smp.get(it.file);
  if (!s) return [];
  const a = analyseRgba(s.s24);
  let r = 0, g = 0, b = 0, n = 0; // the bottom strip, where an on-art progress bar sits
  for (let i = 24 * 21 * 4; i < s.s24.length; i += 4) { r += s.s24[i]!; g += s.s24[i + 1]!; b += s.s24[i + 2]!; n++; }
  const bottom = '#' + [r, g, b].map((v) => Math.round(v / n).toString(16).padStart(2, '0')).join('');
  return [{ ...it, a, bottom, loaderC: contrast(contentPalette(a, null)[0]!, '#000000') }];
});
const art = rows.filter((x) => x.role !== 'logo');
const logos = rows.filter((x) => x.role === 'logo');
console.log('pictures', rows.length, '| posters+backdrops', art.length, '| logos', logos.length);
console.log('no colour (grey): art', pct(art.filter((x) => x.a.gray).length, art.length), '| logos', pct(logos.filter((x) => x.a.gray).length, logos.length));
console.log('loader main colour under 3:1 on black:', rows.filter((x) => x.loaderC < 3).length);
const col = art.filter((x) => !x.a.gray);
const reg = col.filter((x) => contrast('#64d2ff', x.bottom) >= 3 && contrast(hueFill(x.a.hue), x.bottom) < 3).length;
console.log('progress fill fails 3:1 on the art where the default fill passed:', pct(reg, col.length));
