// Round 19: streaming surfaces list only titles that are on the NAS; ghosts (listed by Jellyfin, no file in Radarr / Sonarr)
// are not "on the NAS".
import { afterEach, describe, expect, it } from 'vitest';
import { onlyAvailable, streamable } from '../../server/src/catalog';
import { ArrTruth } from '../../server/src/arrtruth';
import type { TitleSummary } from '../../shared/types';

const t = (state: string) => ({ availability: { state } }) as unknown as TitleSummary;

describe('available-only rows', () => {
  const prev = process.env.STREAM_AVAILABLE_ONLY;
  afterEach(() => (prev === undefined ? delete process.env.STREAM_AVAILABLE_ONLY : (process.env.STREAM_AVAILABLE_ONLY = prev)));
  it('on by default: only ready / partial titles are streamable', () => {
    delete process.env.STREAM_AVAILABLE_ONLY;
    expect(onlyAvailable()).toBe(true);
    expect(streamable(t('ready'))).toBe(true);
    expect(streamable(t('partial'))).toBe(true);
    for (const s of ['ondemand', 'preparing', 'requested', 'unavailable']) expect(streamable(t(s))).toBe(false);
  });
  it('STREAM_AVAILABLE_ONLY=0 turns it off', () => {
    process.env.STREAM_AVAILABLE_ONLY = '0';
    expect(streamable(t('ondemand'))).toBe(true);
  });
});

describe('ghost titles', () => {
  const truth = new ArrTruth({});
  const idx = { at: 0, movies: null, shows: null, movieFiles: new Map([[1, false], [2, true]]), showFiles: new Map([[10, 0], [11, 4]]) };
  it('a title the arr knows with no file on disk is a ghost; one with files, or unknown to the arr, is not', () => {
    expect(truth.ghost(idx, 'movie', 1)).toBe(true);
    expect(truth.ghost(idx, 'movie', 2)).toBe(false);
    expect(truth.ghost(idx, 'movie', 3)).toBe(false);
    expect(truth.ghost(idx, 'tv', 10)).toBe(true);
    expect(truth.ghost(idx, 'tv', 11)).toBe(false);
    expect(truth.ghost(null, 'movie', 1)).toBe(false);
  });
});
