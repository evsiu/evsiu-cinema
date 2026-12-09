// Several devices on one profile playing the same title at once: the device that is actually watching decides the resume point
// (shared/ledger staleSecondScreen). Different profiles never touch each other (one ledger row per profile).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ProgressService, type PlayMeta } from '../../server/src/catalog/progress';
import { StateDb } from '../../server/src/state';
import { resumable, staleSecondScreen } from '../../shared/ledger';

const T0 = Date.UTC(2026, 11, 9, 20);
const film: PlayMeta = { key: 'movie:tmdb:9', keys: ['movie:tmdb:9'], kind: 'movie', tmdb: 9, title: 'Film', durationSec: 6000 };
let clock = T0;
let st: StateDb;
let svc: ProgressService;
beforeEach(() => { clock = T0; st = new StateDb(join(mkdtempSync(join(tmpdir(), 'md-')), 's.db')); svc = new ProgressService({ writeUserData: async () => undefined } as never, st.ledger, 'k', () => clock); });
const row = (p = 'u') => st.ledger.get(p, film.key);
const tick = (ms = 10_000) => { clock += ms; };

describe('staleSecondScreen (pure)', () => {
  const prev = { updatedAt: 200, positionSec: 3000, played: false };
  it('refuses a device that sat still while another moved the point', () => expect(staleSecondScreen(prev, 1200, { pos: 1200, at: 100 })).toBe(true));
  it('accepts it once it plays or seeks again', () => expect(staleSecondScreen(prev, 1210, { pos: 1200, at: 100 })).toBe(false));
  it('accepts when nobody else wrote since', () => expect(staleSecondScreen({ ...prev, updatedAt: 100, positionSec: 1200 }, 1200, { pos: 1200, at: 100 })).toBe(false));
  it('accepts the first report of a play', () => expect(staleSecondScreen(prev, 1200, undefined)).toBe(false));
  it('refuses after another device finished the title', () => expect(staleSecondScreen({ updatedAt: 200, positionSec: 0, played: true, playedAt: 200 }, 1200, { pos: 1200, at: 100 })).toBe(true));
});

describe('phone + TV on one profile', () => {
  it('a paused phone closed later does not pull the TV\'s progress back', () => {
    svc.begin('phone', 'u', 'i', film); svc.begin('tv', 'u', 'i', film);
    tick(); svc.report('u', 'phone', 1200, 'progress');
    tick(); svc.report('u', 'phone', 1205, 'pause');          // phone paused at 20:05
    tick(); svc.report('u', 'tv', 1300, 'progress');
    tick(600_000); svc.report('u', 'tv', 1900, 'stop');        // TV watched on to 31:40 and stopped
    tick(3600_000); const out = svc.reportChecked('u', 'phone', 1205, 'stop'); // an hour later the phone is closed
    expect(out.accepted).toBe(false);
    expect(out.position).toBe(1900);                           // Jellyfin's stop carries the TV's point too
    expect(row()?.positionSec).toBe(1900);
  });

  it('whichever device is really watching wins, back and forth', () => {
    svc.begin('phone', 'u', 'i', film); svc.begin('tv', 'u', 'i', film);
    tick(); svc.report('u', 'tv', 1000, 'progress');
    tick(); svc.report('u', 'phone', 1500, 'progress');
    expect(row()?.positionSec).toBe(1500);
    tick(); svc.report('u', 'tv', 1010, 'progress');           // the TV is playing too: its newer report is newer truth
    expect(row()?.positionSec).toBe(1010);
    tick(); svc.report('u', 'phone', 1600, 'stop');
    expect(row()?.positionSec).toBe(1600);
  });

  it('a paused native player\'s heartbeats do not undo the other screen', () => {
    svc.begin('tv', 'u', 'i', film); svc.begin('phone', 'u', 'i', film);
    tick(); svc.report('u', 'tv', 800, 'pause');
    tick(); svc.report('u', 'phone', 2400, 'progress');
    for (let n = 0; n < 5; n++) { tick(); svc.report('u', 'tv', 800, 'progress'); }
    expect(row()?.positionSec).toBe(2400);
    tick(); svc.report('u', 'tv', 812, 'progress');            // someone presses play on the TV: it is watching again
    expect(row()?.positionSec).toBe(812);
  });

  it('finished on the TV stays finished when the phone that sat paused is closed', () => {
    svc.begin('phone', 'u', 'i', film); svc.begin('tv', 'u', 'i', film);
    tick(); svc.report('u', 'phone', 1200, 'pause');
    tick(); svc.report('u', 'tv', 5900, 'stop');
    expect(row()?.played).toBe(true);
    tick(); svc.report('u', 'phone', 1200, 'stop');
    expect(row()?.positionSec).toBe(0);
    expect(resumable(row()!)).toBe(false);                     // not back in Continue Watching at 20:00
  });

  it('two profiles watching the same film keep their own places', () => {
    svc.begin('a', 'u', 'i', film); svc.begin('b', 'v', 'i', film);
    tick(); svc.report('u', 'a', 1000, 'progress');
    tick(); svc.report('v', 'b', 4000, 'progress');
    tick(); svc.report('u', 'a', 1000, 'stop');
    expect(row('u')?.positionSec).toBe(1000);
    expect(row('v')?.positionSec).toBe(4000);
  });
});
