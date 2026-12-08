// Edison (8 Dec 2026): no whole-show fetch. Episodes are fetched one at a time, and the next one is prepared ahead while this one plays,
// on every device (the Fire TV native player included).
import { describe, expect, it, vi } from 'vitest';
import { fetchEpisodeId } from '../../shared/prewarm';
import { nativeNextAhead } from '../../web/src/native/nextAhead';
import type { PrepareEvent } from '../../shared/types';

describe('fetchEpisodeId: one episode, never a season', () => {
  const ep = (id: string, state: string, season = 2, number = 5) => ({ id, season, number, availability: { state } });
  it('a TMDB episode id is used as is', () => expect(fetchEpisodeId(9, ep('tmdbep-9-2-5', 'ondemand'))).toBe('tmdbep-9-2-5'));
  it('a ghost Jellyfin episode (file gone) becomes its TMDB episode', () => expect(fetchEpisodeId(9, ep('jfep-abc', 'ondemand'))).toBe('tmdbep-9-2-5'));
  it('a ready episode keeps its library id', () => expect(fetchEpisodeId(9, ep('jfep-abc', 'ready'))).toBe('jfep-abc'));
  it('no TMDB id or no numbers: unchanged', () => {
    expect(fetchEpisodeId(undefined, ep('jfep-abc', 'ondemand'))).toBe('jfep-abc');
    expect(fetchEpisodeId(9, ep('jfep-abc', 'ondemand', 0, 3))).toBe('jfep-abc');
  });
});

describe('nativeNextAhead: the Fire TV native player prepares the next episode', () => {
  const setup = (episodeId = 'tmdbep-9-1-2', enabled = true) => {
    let onEvent: ((e: PrepareEvent) => void) | undefined;
    const src = { prepare: vi.fn((_t: unknown, cb: (e: PrepareEvent) => void, _o?: unknown) => ((onEvent = cb), () => undefined)), resolveAhead: vi.fn() };
    let t = 0;
    const a = nativeNextAhead(src, { next: { titleId: 'tmdb-tv-9', episodeId, label: '', still: { kind: 'proc', seed: '', label: '', variant: 'still' } }, durationSec: 2400 }, enabled, () => t);
    return { a, src, fire: (e: PrepareEvent) => onEvent!(e), advance: (ms: number) => (t += ms) };
  };
  it('nothing before 90 s, then exactly one episode request, in the background', () => {
    const { a, src } = setup();
    a.progress(30);
    expect(src.prepare).not.toHaveBeenCalled();
    a.progress(95);
    a.progress(100);
    expect(src.prepare).toHaveBeenCalledTimes(1);
    expect(src.prepare.mock.calls[0][2]).toEqual({ episodeId: 'tmdbep-9-1-2', background: true });
  });
  it('a failed try is retried after a minute, at most 3 tries; ready stops it', () => {
    const { a, src, fire, advance } = setup();
    a.progress(95);
    fire({ step: 'failed', progress: 0, message: 'x' });
    a.progress(96);
    expect(src.prepare).toHaveBeenCalledTimes(1);
    advance(61_000);
    a.progress(97);
    expect(src.prepare).toHaveBeenCalledTimes(2);
    fire({ step: 'ready', progress: 1, message: 'Ready' });
    advance(61_000);
    a.progress(98);
    expect(src.prepare).toHaveBeenCalledTimes(2);
  });
  it('off in Settings, or the next episode already on the NAS: nothing is asked for', () => {
    const off = setup('tmdbep-9-1-2', false);
    off.a.progress(500);
    expect(off.src.prepare).not.toHaveBeenCalled();
    const lib = setup('jfep-xyz');
    lib.a.progress(500);
    expect(lib.src.prepare).not.toHaveBeenCalled();
  });
});
