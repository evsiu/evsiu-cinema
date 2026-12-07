// Round 9 (Edison): nothing is fetched automatically from browsing. The only automatic fetch is the next single
// episode while watching ("Prepare the next episode", default on); background downloads are an explicit opt-in.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { DEFAULT_SETTINGS } from '../../shared/types';

const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('fetch policy', () => {
  it('defaults: background downloads Off, next episode On', () => {
    expect(DEFAULT_SETTINGS.prewarm).toBe(false);
    expect(DEFAULT_SETTINGS.prepareNext).toBe(true);
  });
  it('the title page, hero and cards never call prewarm or request (no title-open / play-focus triggers)', () => {
    for (const f of ['web/src/pages/Title.tsx', 'web/src/components/Hero.tsx', 'web/src/components/cards.tsx', 'web/src/components/Preview.tsx', 'web/src/data/prefetch.ts']) {
      const s = src(f);
      expect(s, f).not.toMatch(/\.prewarm\(/);
      expect(s, f).not.toMatch(/'title-open'|'play-focus'/);
    }
  });
  it('the player prewarms only the next episode; Play on an On-demand title goes straight to Preparing (no confirm)', () => {
    const s = src('web/src/player/Player.tsx');
    // v34: the next episode is prepared by a retrying background job (source.prepare with background: true — one episode,
    // never a season), not a one-shot prewarm
    expect(s.match(/source\.prewarm\(/g) ?? []).toHaveLength(0);
    const calls = s.match(/source\.prepare\(title[\s\S]*?background: true \}\)/g) ?? [];
    expect(calls.length).toBe(1);
    expect(s).toContain('settings.prepareNext === false');
    expect(s).not.toContain('Get and play now?');
    expect(s).not.toContain('confirm-get');
  });
  it('both sources gate next-episode on prepareNext and everything else on the opt-in', () => {
    for (const f of ['web/src/data/live/LiveSource.ts', 'web/src/data/mock/MockSource.ts']) expect(src(f), f).toMatch(/reason === 'next-episode' \? st\.prepareNext === false : !st\.prewarm/);
  });
});
