import { describe, expect, it } from 'vitest';
import { watchStatus } from '../../server/src/routes8';
import type { StatusResponse } from '../../shared/api';

const res = (step: 'ready' | 'searching'): StatusResponse => ({ titleId: 'tmdb-tv-1', availability: step === 'ready' ? { state: 'ready' } : { state: 'preparing', progress: 0.2 }, event: { step, progress: step === 'ready' ? 1 : 0.2, message: step } }) as StatusResponse;

describe('"Notify me" on an episode', () => {
  // the show already has S1E1 on the NAS (title-level status: ready), S1E5 was asked for and is still being searched
  const cat = { status: async () => res('ready'), episodeStatus: async () => res('searching') };
  const s = {} as never;
  it('waits for that episode, not for the show to have any episode', async () => {
    expect((await watchStatus(cat, s, { titleId: 'tmdb-tv-1', lane: 'now', episodeId: 'tmdbep-1-1-5' })).event.step).toBe('searching');
  });
  it('a title (or season) watch still asks about the title', async () => {
    expect((await watchStatus(cat, s, { titleId: 'tmdb-tv-1', lane: 'now' })).event.step).toBe('ready');
    expect((await watchStatus(cat, s, { titleId: 'tmdb-tv-1', lane: 'now', episodeId: 'jfep-abc' })).event.step).toBe('ready');
  });
});
