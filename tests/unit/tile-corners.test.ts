// Edison (10 Dec 2026): tiles showed a faint squarer corner behind their rounded one. Cause: `corner-shape: squircle` on the tile while its
// inner layers (sheen, lit rim, focus wash, all `border-radius: inherit`) stayed circular, because corner-shape is not inherited; Safari and
// the Fire TV WebView ignore corner-shape altogether. Pinned: no stylesheet uses corner-shape, so every layer of a tile has one shape.
import { readFileSync, readdirSync } from 'node:fs';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const dir = 'web/src/styles/';
describe('tile corners', () => {
  it('no stylesheet sets corner-shape (one plain radius on every layer)', () => {
    const hits: string[] = [];
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.css'))) {
      postcss.parse(readFileSync(dir + f, 'utf8')).walkDecls((d) => {
        if (d.prop === 'corner-shape') hits.push(`${f}: ${(d.parent as postcss.Rule).selector}`);
      });
    }
    expect(hits).toEqual([]);
  });
});
