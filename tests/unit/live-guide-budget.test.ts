// Page-load budget for the Live guide (the heaviest payload): programmes ship trimmed, synopses on demand, and the
// assembled guide is the same object while its caches are warm (so the serialised body / ETag / brotli are reused).
import { describe, expect, it, vi } from 'vitest';
import { SwrCache } from '../../shared/swr';
import { LiveTvService, programFrom } from '../../server/src/live/livetv';
import { BigMemo } from '../../server/src/app';

const prog = (i: number, ch: string) => ({
  Id: `p${i}`, ChannelId: ch, Name: `Show ${i}`, Overview: 'x'.repeat(180), Genres: ['Drama'],
  StartDate: '2026-10-29T15:00:00.0000000Z', EndDate: '2026-10-29T15:30:00.0000000Z',
  IsSports: false, IsNews: false, IsKids: false, IsMovie: false, IsPremiere: false, IsSeries: true, IsRepeat: true,
});

describe('programFrom (guide cell)', () => {
  it('omits false flags, shortens times, and leaves the synopsis out', () => {
    const c = programFrom(prog(1, 'c1') as never);
    expect(c).not.toHaveProperty('overview');
    for (const k of ['isSports', 'isNews', 'isKids', 'isMovie', 'isNew']) expect(c).not.toHaveProperty(k);
    expect(c.start).toBe('2026-10-29T15:00:00Z');
    expect(Date.parse(c.start)).toBe(Date.parse('2026-10-29T15:00:00.0000000Z'));
  });
  it('keeps true flags and (when asked) the synopsis', () => {
    const c = programFrom({ ...prog(2, 'c1'), IsSports: true, IsPremiere: true } as never, true);
    expect(c.isSports).toBe(true);
    expect(c.isNew).toBe(true);
    expect(c.overview).toHaveLength(180);
  });
});

function service(now: () => number = () => Date.parse('2026-10-29T15:10:00Z')) {
  const channels = Array.from({ length: 300 }, (_, i) => ({ Id: `c${i}`, Name: `Chan ${i}`, ChannelNumber: String(i + 1) }));
  const items = channels.flatMap((c, ci) => Array.from({ length: 36 }, (_, k) => prog(ci * 36 + k, c.Id)));
  const getPrograms = vi.fn(async () => ({ data: { Items: items } }));
  const getLiveTvChannels = vi.fn(async () => ({ data: { Items: channels } }));
  const jf = { liveTv: () => ({ getPrograms, getLiveTvChannels }) };
  const cache = new SwrCache(now);
  const svc = new LiveTvService(jf as never, cache, now);
  return { svc, getPrograms, getLiveTvChannels, cache };
}
const s = { token: 't', userId: 'u1', isKids: false };

describe('LiveTvService.guide', () => {
  it('a 300-channel guide stays within the payload budget (no synopses, no false flags)', async () => {
    const { svc } = service();
    const json = JSON.stringify(await svc.guide(s, 24));
    expect(json.length / 10_800).toBeLessThan(300); // bytes per programme incl. channel overhead (was ~530 with synopsis + flags)
    expect(json).not.toContain('"overview"');
    expect(json).not.toContain('"isSports":false');
  });
  it('returns the same assembled array while caches are warm, and one upstream call each', async () => {
    const { svc, getPrograms, getLiveTvChannels } = service();
    const a = await svc.guide(s, 24);
    const b = await svc.guide(s, 24);
    expect(b).toBe(a);
    expect(getPrograms).toHaveBeenCalledTimes(1);
    expect(getLiveTvChannels).toHaveBeenCalledTimes(1);
  });
  it('serves a synopsis on demand without another upstream call', async () => {
    const { svc, getPrograms } = service();
    await svc.guide(s, 24);
    expect(await svc.overview(s, 'p5')).toHaveLength(180);
    expect(await svc.overview(s, 'nope')).toBe('');
    expect(getPrograms).toHaveBeenCalledTimes(1);
  });
});

// Wasted-work audit (9 Dec 2026): the programme query costs Jellyfin ~10 s and 16 MB per call on the NAS, and the Live keep-warm
// (every 25 s for 3 h after a Live visit) re-ran it every 2 minutes. Its content only changes with Jellyfin's guide; the window moves
// every half hour.
describe('the Live keep-warm does not re-query Jellyfin inside a guide window', () => {
  it('one programme query per half-hour window, and the previous window is dropped', async () => {
    let t = Date.parse('2026-10-29T15:00:05Z');
    const { svc, getPrograms, cache } = service(() => t);
    for (let i = 0; i < 70; i++) { await svc.guide(s, 24); t += 25_000; } // 29 min of keep-warm calls
    await new Promise((r) => setTimeout(r, 0));
    expect(getPrograms).toHaveBeenCalledTimes(1);
    t = Date.parse('2026-10-29T15:31:00Z'); // the next window
    await svc.guide(s, 24);
    expect(getPrograms).toHaveBeenCalledTimes(2);
    expect(cache.entries(['live:pg:']).length).toBe(1);
  });
});

describe('BigMemo', () => {
  it('memoises only big strings and evicts the oldest', () => {
    const m = new BigMemo<number>(2, 10);
    m.set('small', 1);
    expect(m.get('small')).toBeUndefined();
    m.set('a'.repeat(10), 1);
    m.set('b'.repeat(10), 2);
    m.set('c'.repeat(10), 3);
    expect(m.get('a'.repeat(10))).toBeUndefined();
    expect(m.get('c'.repeat(10))).toBe(3);
  });
});
