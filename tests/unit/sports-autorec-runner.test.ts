// The server's recording-rules runner (server/src/sports/autorec.ts) against fakes of Jellyfin, the feed and the state store: it schedules
// once, remembers what it scheduled, deletes only its own recordings whose days are up, and does nothing it can't do safely.
import { describe, expect, it } from 'vitest';
import { AutoRecorder, autoRecStore, type AutoRecDeps } from '../../server/src/sports/autorec';
import type { SportGame } from '../../shared/sports';
import type { LiveChannel, Recording, RecordingsData } from '../../shared/types';

const NOW = Date.parse('2026-12-14T23:00:00Z');
const H = 3600_000;
const iso = (t: number) => new Date(t).toISOString();
const knicks: SportGame = {
  id: 'g1', name: 'Boston Celtics at New York Knicks', start: iso(NOW + H), state: 'pre', detail: '', broadcast: 'ESPN',
  sides: [{ name: 'Boston Celtics', short: 'BOS', teamId: '2' }, { name: 'New York Knicks', short: 'NYK', teamId: '18' }],
};
const guide = [{ id: 'jf-espn', number: 1, name: 'ESPN', logoSeed: 'e', programs: [{ id: 'p1', title: 'NBA Basketball', episode: 'Boston Celtics at New York Knicks', start: iso(NOW + H), end: iso(NOW + 3.5 * H) }] }] as unknown as LiveChannel[];

function rig(o: { session?: boolean; recordingsFail?: boolean; playingFail?: boolean; recordings?: Recording[] } = {}) {
  const kv = new Map<string, string>();
  const calls = { record: [] as string[], del: [] as string[], audit: [] as string[], boards: 0 };
  const dvr: RecordingsData = { recordings: o.recordings ?? [], scheduled: [], series: [] };
  const deps: AutoRecDeps = {
    store: autoRecStore({ kvAll: (ns) => [...kv].filter(([k]) => k.startsWith(`${ns}/`)).map(([k, value]) => ({ key: k.slice(ns.length + 1), value })), kvPut: (ns, key, v) => void kv.set(`${ns}/${key}`, v) }),
    session: async () => (o.session === false ? undefined : { token: 'key', userId: 'admin' }),
    live: {
      guide: async () => guide,
      record: async (_s, programId) => {
        calls.record.push(programId);
        dvr.scheduled.push({ id: `t-${programId}`, programId, channelId: 'jf-espn', channelName: 'ESPN', title: 'NBA Basketball', start: iso(NOW + H), end: iso(NOW + 3.5 * H), status: 'scheduled' });
      },
      recordings: async () => {
        if (o.recordingsFail) throw new Error('Jellyfin is down');
        return dvr;
      },
      deleteRecording: async (_s, id) => void calls.del.push(id),
    },
    scoreboard: async (league) => {
      calls.boards++;
      return { games: league === 'nba' ? [knicks] : [] };
    },
    playingNow: async () => {
      if (o.playingFail) throw new Error('sessions unreadable');
      return new Set<string>();
    },
    audit: (action, target, ok) => void calls.audit.push(`${action} ${ok ? 'ok' : 'fail'} ${target}`),
    now: () => NOW,
  };
  return { rec: new AutoRecorder(deps), calls, kv, dvr };
}

describe('the recording rules runner', () => {
  it('schedules a picked team\'s game once, audits it, and shows it as coming up', async () => {
    const { rec, calls } = rig();
    rec.setRules({ teams: [{ league: 'nba', teamId: '18', name: 'New York Knicks' }], playoffs: [], keepDays: 7 });
    await rec.run(true);
    await rec.run();
    expect(calls.record).toEqual(['p1']);
    expect(calls.audit).toEqual(['sports.autorec.record ok Boston Celtics at New York Knicks']);
    expect(calls.boards).toBe(8); // four days, two passes
    const st = await rec.status();
    expect(st.available).toBe(true);
    expect(st.upcoming.map((u) => [u.gameId, u.channelName, u.why])).toEqual([['g1', 'ESPN', 'team']]);
  });

  it('without the server\'s own session (no API key) does nothing and says why', async () => {
    const { rec, calls } = rig({ session: false });
    rec.setRules({ teams: [{ league: 'nba', teamId: '18', name: 'New York Knicks' }], keepDays: 7 });
    await rec.run(true);
    expect(calls.record).toEqual([]);
    const st = await rec.status();
    expect(st.available).toBe(false);
    expect(st.note).toMatch(/API key/);
  });

  it('a DVR it cannot read stops the pass: nothing scheduled, nothing deleted', async () => {
    const { rec, calls } = rig({ recordingsFail: true });
    rec.setRules({ teams: [{ league: 'nba', teamId: '18', name: 'New York Knicks' }], keepDays: 7 });
    await rec.run(true);
    expect(calls.record).toEqual([]);
    expect(calls.del).toEqual([]);
  });

  it('deletes its own recording whose days are up, not one made by hand; nothing when who is playing what cannot be read', async () => {
    const ended = NOW - 8 * 24 * H;
    const mine: Recording = { id: 'jf-auto', title: 'NBA Basketball', channelId: 'jf-espn', channelName: 'ESPN', start: iso(ended - 2.5 * H), end: iso(ended), status: 'completed', programId: 'old-p' };
    const byHand: Recording = { ...mine, id: 'jf-hand', programId: 'hand-p', channelName: 'TNT' };
    const ledger = JSON.stringify([{ league: 'nba', gameId: 'old', programId: 'old-p', title: 'Old game', channelName: 'ESPN', start: mine.start, end: mine.end, why: 'team', at: ended - 3 * H }]);
    for (const playingFail of [true, false]) {
      const { rec, calls, kv } = rig({ recordings: [mine, byHand], playingFail });
      kv.set('sports-autorec/made', ledger);
      rec.setRules({ teams: [], playoffs: ['nba'], keepDays: 7 });
      await rec.run();
      expect(calls.del).toEqual(playingFail ? [] : ['jf-auto']);
    }
  });

  it('a rules change only schedules: a shorter keep deletes nothing until the next timed pass (a mis-tap can be undone)', async () => {
    const ended = NOW - 8 * 24 * H;
    const mine: Recording = { id: 'jf-auto', title: 'NBA Basketball', channelId: 'jf-espn', channelName: 'ESPN', start: iso(ended - 2.5 * H), end: iso(ended), status: 'completed', programId: 'old-p' };
    const { rec, calls, kv } = rig({ recordings: [mine] });
    kv.set('sports-autorec/made', JSON.stringify([{ league: 'nba', gameId: 'old', programId: 'old-p', title: 'Old', channelName: 'ESPN', start: mine.start, end: mine.end, why: 'team', at: 0 }]));
    rec.setRules({ teams: [], playoffs: [], keepDays: 3 });
    await rec.run(true);
    expect(calls.del).toEqual([]);
    rec.setRules({ teams: [], playoffs: [], keepDays: 0 });
    await rec.run();
    expect(calls.del).toEqual([]);
  });

  it('keeps everything when set to keep until deleted', async () => {
    const ended = NOW - 40 * 24 * H;
    const mine: Recording = { id: 'jf-auto', title: 'NBA Basketball', channelId: 'jf-espn', channelName: 'ESPN', start: iso(ended - 2.5 * H), end: iso(ended), status: 'completed', programId: 'old-p' };
    const { rec, calls, kv } = rig({ recordings: [mine] });
    kv.set('sports-autorec/made', JSON.stringify([{ league: 'nba', gameId: 'old', programId: 'old-p', title: 'Old', channelName: 'ESPN', start: mine.start, end: mine.end, why: 'team', at: 0 }]));
    rec.setRules({ teams: [], playoffs: [], keepDays: 0 });
    await rec.run();
    expect(calls.del).toEqual([]);
  });
});
