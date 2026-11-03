import { describe, expect, it } from 'vitest';
import { seasonTiles } from '../../shared/catalog/brands';
import { bootPendingVerdict, BOOT_PROOF_MS } from '../../web/src/app/diag';

const days: Date[] = [];
for (let t = Date.UTC(2026, 0, 1, 12); t < Date.UTC(2028, 0, 1, 12); t += 864e5) days.push(new Date(t));
const iso = (d: Date) => d.toISOString().slice(0, 10);

describe('the season card on the shelf', () => {
  it('every day of 2026-2027 has the season-wide card (no server filter)', () => {
    const missing = days.filter((d) => !seasonTiles(d).some((t) => t.key === 'season')).map(iso);
    expect(missing).toEqual([]);
  });
  it('with the server filter, the season-wide card stays as long as one of its collections is filled', () => {
    const missing = days.filter((d) => {
      const wide = seasonTiles(d).find((t) => t.key === 'season')!;
      return !seasonTiles(d, { only: new Set([wide.collections[wide.collections.length - 1]!]) }).some((t) => t.key === 'season');
    }).map(iso);
    expect(missing).toEqual([]);
  });
});

describe('boot pending flag (lite mode must not trip on a quick second page load)', () => {
  it('no flag: not flagged, remembers the start', () => {
    expect(bootPendingVerdict(null, 1000)).toEqual({ neverPainted: false, next: '1000' });
  });
  it('a launch only seconds old is unproven, not a hang; keeps the original start', () => {
    expect(bootPendingVerdict('1000', 1000 + BOOT_PROOF_MS - 1)).toEqual({ neverPainted: false, next: '1000' });
  });
  it('a launch that stayed unpainted past the proof window is a hang', () => {
    expect(bootPendingVerdict('1000', 1000 + BOOT_PROOF_MS).neverPainted).toBe(true);
  });
  it('the old "1" format counts as a hang', () => {
    expect(bootPendingVerdict('1', 50_000).neverPainted).toBe(true);
  });
});
