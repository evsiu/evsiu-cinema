import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));

describe('the swarm is the only loader visual (no ring, arc, track, bead or dots)', () => {
  it('no source or stylesheet defines or renders ring/arc/dot loader parts', () => {
    const files = walk('web/src').filter((f) => /\.(tsx?|css)$/.test(f));
    const bad = /ml-arc|ml-track|ml-rim|ml-spin|\bgl-(bead|ring|dot)|MetaLoader/;
    expect(files.filter((f) => bad.test(readFileSync(f, 'utf8')))).toEqual([]);
  });
  it('SwarmLoader renders a canvas only (no svg / circle)', () => {
    expect(readFileSync('web/src/fx/SwarmLoader.tsx', 'utf8')).not.toMatch(/<svg|<circle/);
  });
});
