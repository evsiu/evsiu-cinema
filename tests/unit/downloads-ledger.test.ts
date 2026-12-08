import { describe, expect, it } from 'vitest';
import { DEFAULT_DOWNLOAD_POLICY as P } from '../../shared/downloads';
import { DownloadLedger } from '../../server/src/catalog/downloads';
import { StateDb } from '../../server/src/state';

const DAY = 86_400_000;
const mk = () => new DownloadLedger(new StateDb(':memory:').db);
const base = { profile: 'p', titleId: 't', kind: 'movie' as const, title: 'T', deviceId: 'd', deviceName: 'D', quality: 'standard' as const };

describe('download ledger', () => {
  it('sweep: marks ended copies, fails ones that never finished, forgets old rows', () => {
    const l = mk();
    const a = l.create({ ...base, issuedAt: 0, expiresAt: 14 * DAY });
    l.complete(a.id, 10, 1000);
    const b = l.create({ ...base, titleId: 'u', issuedAt: 0, expiresAt: 14 * DAY }); // never completed
    const c = l.create({ ...base, titleId: 'v', issuedAt: 0, expiresAt: 14 * DAY });
    l.complete(c.id, 10, 1000);
    l.revoke(c.id, 5 * DAY);
    const r1 = l.sweep(1 * DAY);
    expect(r1).toEqual({ expired: 0, failed: 1, removed: 0 });
    expect(l.get(b.id)!.state).toBe('failed');
    const r2 = l.sweep(14 * DAY + 1);
    expect(r2.expired).toBe(1);
    expect(l.get(a.id)!.state).toBe('expired');
    const r3 = l.sweep(14 * DAY + 14 * DAY + 2);
    expect(r3.removed).toBeGreaterThanOrEqual(2);
    expect(l.get(a.id)).toBeUndefined();
  });
  it('played() shortens, liveCount ignores ended and revoked', () => {
    const l = mk();
    const a = l.create({ ...base, issuedAt: 0, expiresAt: 14 * DAY });
    l.complete(a.id, 1, 1);
    expect(l.liveCount('p', 1 * DAY)).toBe(1);
    const p = l.played(a.id, 2 * DAY, P)!;
    expect(p.expiresAt).toBe(2 * DAY + 48 * 3_600_000);
    l.revoke(a.id, 3 * DAY);
    expect(l.liveCount('p', 3 * DAY)).toBe(0);
  });
});
