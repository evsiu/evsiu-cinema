// A page that could not read a list used to put an empty one in the shared page cache, over the last good answer: after one missed answer
// in the top bar's sports count, the Recordings page said there were no recordings. An empty stand-in goes in useData's `onError`.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : []; });

describe('the shared page cache', () => {
  it('never holds an empty list that stands for a failed read', () => {
    const src = join(__dirname, '../../web/src');
    const bad = files(src).flatMap((f) => readFileSync(f, 'utf8').split('\n').map((l, i) => ({ at: `${f.slice(src.length + 1)}:${i + 1}`, l })))
      .filter(({ l }) => /\buseData(<.*?>)?\(/.test(l) && !/Promise\.all\(/.test(l) && /\.catch\(\(\) => (\[\]|\(\{|undefined|null)/.test(l) && /\], ['"`\w]/.test(l));
    expect(bad.map((b) => b.at)).toEqual([]);
  });
});
