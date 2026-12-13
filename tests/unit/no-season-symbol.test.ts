// Edison (12 Dec): seasonal and holiday tiles, their own pages, the Home seasonal rows and the collection covers carry
// no symbol (the small snowflake / moon / leaf mark in the corner). The name and the art say what the season is.
// This keeps it from coming back on any client: the web app (which the TV apps show) and the native TV code.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COLLECTIONS } from '../../shared/catalog/collections';

const root = join(__dirname, '..', '..');
const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'build' || name === 'dist' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|css|kt|java|swift|js|html)$/.test(name)) out.push(p);
  }
  return out;
};

describe('no season symbol anywhere', () => {
  it('no source draws the season mark', () => {
    const files = [...walk(join(root, 'web', 'src')), ...walk(join(root, 'clients'))];
    const hits = files.filter((f) => /SeasonOrnament|season-ornament|row-ornament|bt-orn\b|glyph-season/.test(readFileSync(f, 'utf8')));
    expect(hits.map((f) => f.slice(root.length + 1))).toEqual([]);
  });

  it('a seasonal collection cover draws no glyph (the cover keeps its art and name)', () => {
    const src = readFileSync(join(root, 'web', 'src', 'components', 'SeasonalDecor.tsx'), 'utf8');
    const body = src.slice(src.indexOf('export function CollectionGlyph'));
    expect(body.split('\n')[1]).toMatch(/if \(def\.theme\) return null/);
    expect(COLLECTIONS.filter((d) => d.theme).length).toBeGreaterThan(5);
  });
});
