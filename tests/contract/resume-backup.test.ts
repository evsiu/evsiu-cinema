// The TV app's own copy of the saved place, and plays nobody is watching (23 Dec 2026).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as J from '../fixtures/jellyfin';
import { MERIDIAN, resumeApp } from './resume-app';

let A: Awaited<ReturnType<typeof resumeApp>>;
beforeAll(async () => { A = await resumeApp(); });
afterAll(() => A?.close());

describe('the TV app saves the place itself when its page is deaf (22 Dec 2026)', () => {
  it('no report from the page at all: the app’s own progress and stop are the saved place', async () => {
    const s = await A.play(MERIDIAN, { startSec: 0 });
    await A.report(s, 2322, 'progress', { backup: true });
    expect(A.ledger()?.positionSec).toBe(2322);
    await A.report(s, 2350, 'stop', { backup: true });
    expect(A.ledger()?.positionSec).toBe(2350);
    expect((await A.play()).startSec).toBe(2346);
  });

  it('a page that reports is the one that counts: the app’s copies of the same play change nothing', async () => {
    const s = await A.play(MERIDIAN, { startSec: 0 });
    await A.report(s, 3000, 'progress');
    await A.report(s, 2999, 'progress', { backup: true });
    expect(A.ledger()?.positionSec).toBe(3000);
    await A.report(s, 3100, 'stop');
    const n = A.fakes.calls.length;
    await A.report(s, 3099, 'stop', { backup: true });
    expect(A.ledger()?.positionSec).toBe(3100);
    expect(A.fakes.calls.slice(n).filter((c) => c.path.startsWith('/Sessions/Playing'))).toHaveLength(0);
  });

  it('a stop kept on the box (power cut) arrives at the next start; one older than what is saved does not count', async () => {
    const s = await A.play(MERIDIAN, { startSec: 0 });
    const at = Date.now();
    await A.report(s, 3300, 'progress', { backup: true, queued: true, at, sentAt: at + 60_000 }); // a minute old: older than the 3100 above
    expect(A.ledger()?.positionSec).toBe(3100);
    await A.report(s, 3300, 'progress', { backup: true, queued: true, at: Date.now(), sentAt: Date.now() });
    expect(A.ledger()?.positionSec).toBe(3300);
  });
});

describe('plays nobody is watching move no saved place', () => {
  it('a browser driven by a script (automated), and a measurement (probe): not in the ledger, not in Jellyfin', async () => {
    const before = A.ledger()?.positionSec;
    const jf = A.jfPos();
    for (const flag of [{ automated: true }, { probe: true }]) {
      const s = await A.play(MERIDIAN, flag);
      expect(s.untracked).toBe(true);
      const n = A.fakes.calls.length;
      await A.report(s, 5000, 'progress');
      await A.report(s, 5000, 'progress', { backup: true });
      await A.report(s, 5100, 'stop');
      expect(A.ledger()?.positionSec).toBe(before);
      expect(A.jfPos()).toBe(jf);
      expect(A.fakes.calls.slice(n).filter((c) => c.path.startsWith('/Sessions/Playing'))).toHaveLength(0);
    }
    // the server restarted meanwhile: the report itself says so
    await A.app.inject({ method: 'POST', url: '/api/playback/report', headers: A.headers, payload: { itemId: J.IDS.meridian, mediaSourceId: 'ms1', playSessionId: 'gone2', positionSec: 5200, event: 'stop', untracked: true } });
    expect(A.ledger()?.positionSec).toBe(before);
    expect((await A.play()).untracked).toBeUndefined();
  });
});
