import { describe, expect, it } from 'vitest';
import type { Episode, HomeData, TitleDetail } from '../../shared/types';
import { pickEpisode, pickFromHome, planResolution, planVoice, playRoute, type VoiceCommand, type VoiceResolution } from '../../web/src/voice/voice';

const ep = (id: string, season: number, number: number, progress?: number): Episode => ({ id, showId: 's', season, number, title: id, overview: '', runtimeMin: 40, still: { kind: 'proc', seed: id, label: id, variant: 'still' }, availability: { state: 'ready' }, ...(progress ? { user: { progress } } : {}) }) as Episode;
const show = (nextEpisodeId: string, progress = 0): Pick<TitleDetail, 'seasons' | 'nextEpisodeId'> => ({
  nextEpisodeId,
  seasons: [{ number: 1, episodes: [ep('e1', 1, 1), ep('e2', 1, 2, nextEpisodeId === 'e2' ? progress : 0)] }, { number: 2, episodes: [ep('e3', 2, 1)] }] as TitleDetail['seasons'],
});
const cmd = (o: Partial<VoiceCommand>): VoiceCommand => ({ id: 'c', at: 0, mode: 'play', ...o });
const api = (t?: Pick<TitleDetail, 'seasons' | 'nextEpisodeId'>, home?: Pick<HomeData, 'rows'>) => ({
  getTitle: async () => t as TitleDetail,
  getHome: async () => (home ?? { rows: [] }) as HomeData,
});

describe('pickEpisode', () => {
  it('play / resume = the Play button\'s episode', () => {
    expect(pickEpisode(show('e2', 0.4), 'play')).toBe('e2');
    expect(pickEpisode(show('e2', 0.4), 'resume')).toBe('e2');
    expect(pickEpisode(show('zzz'), 'play')).toBe('e1');
  });
  it('next = the one after a started episode, the same one when it is unwatched', () => {
    expect(pickEpisode(show('e2', 0.4), 'next')).toBe('e3');
    expect(pickEpisode(show('e2', 0), 'next')).toBe('e2');
    expect(pickEpisode(show('e3', 0.5), 'next')).toBe('e3'); // last episode: stays
  });
  it('no episodes', () => expect(pickEpisode({ seasons: [], nextEpisodeId: undefined }, 'play')).toBeUndefined());
});

describe('planVoice', () => {
  it('a movie plays directly', async () => {
    expect(await planVoice(cmd({ titleId: 'tmdb-1', kind: 'movie', title: 'Dune' }), api())).toEqual({ path: '/play/tmdb-1', say: 'Alexa: Dune' });
  });
  it('an episode the server found is used as is', async () => {
    expect((await planVoice(cmd({ titleId: 'tmdb-tv-2', kind: 'show', episodeId: 'jfep-9' }), api()))!.path).toBe('/play/tmdb-tv-2?episode=jfep-9');
  });
  it('a show without an episode asks the title page for the resume point', async () => {
    expect((await planVoice(cmd({ titleId: 'tmdb-tv-2', kind: 'show' }), api(show('e2', 0.3))))!.path).toBe('/play/tmdb-tv-2?episode=e2');
    expect((await planVoice(cmd({ titleId: 'tmdb-tv-2', kind: 'show', mode: 'next' }), api(show('e2', 0.3))))!.path).toBe('/play/tmdb-tv-2?episode=e3');
  });
  it('the next episode is not out yet: the show page, never a waiting screen', async () => {
    const t = show('e3');
    t.seasons![1].episodes[0].unreleased = { label: 'Not released yet', until: '2999-01-02' };
    expect((await planVoice(cmd({ titleId: 'tmdb-tv-2', kind: 'show' }), api(t)))!.path).toBe('/title/show/tmdb-tv-2');
    t.seasons![1].episodes[0].unreleased!.until = '2020-01-02'; // its day has come since
    expect((await planVoice(cmd({ titleId: 'tmdb-tv-2', kind: 'show' }), api(t)))!.path).toBe('/play/tmdb-tv-2?episode=e3');
  });
  it('resume with no title takes Continue Watching; nothing there is null', async () => {
    const home = { rows: [{ id: 'continue', title: 'c', layout: 'landscape', items: [{ title: { id: 'tmdb-7' }, episode: { id: 'e5' } }] }] } as unknown as HomeData;
    expect((await planVoice(cmd({ mode: 'resume' }), api(undefined, home)))!.path).toBe('/play/tmdb-7?episode=e5');
    expect(await planVoice(cmd({ mode: 'resume' }), api())).toBeNull();
    expect(await planVoice(cmd({ mode: 'play' }), api())).toBeNull();
  });
  it('a failing title lookup still starts the show', async () => {
    const bad = { getTitle: async () => { throw new Error('slow'); }, getHome: async () => ({ rows: [] }) as unknown as HomeData };
    expect((await planVoice(cmd({ titleId: 'tmdb-tv-2', kind: 'show' }), bad))!.path).toBe('/play/tmdb-tv-2');
  });
  it('encodes ids', () => expect(playRoute('a b/c', 'x&y')).toBe('/play/a%20b%2Fc?episode=x%26y'));
});

describe('pickFromHome / planResolution', () => {
  it('prefers Continue Watching, falls back to Up Next', () => {
    const rows = [{ id: 'upnext', items: [{ title: { id: 'u' } }] }, { id: 'continue', items: [{ title: { id: 'c' } }] }] as unknown as HomeData['rows'];
    expect(pickFromHome({ rows }, 'resume')).toEqual({ titleId: 'c', episodeId: undefined });
    expect(pickFromHome({ rows: rows.slice(0, 1) }, 'resume')).toEqual({ titleId: 'u', episodeId: undefined });
    expect(pickFromHome({ rows: [] }, 'resume')).toBeNull();
  });
  const res = (o: Partial<VoiceResolution>): VoiceResolution => ({ request: { title: 'dune', mode: 'play' }, decision: 'play', alternatives: [], ...o });
  it('a clear match plays; ambiguous / none / a problem go to Search', async () => {
    expect((await planResolution(res({ best: { id: 'tmdb-2', kind: 'movie', title: 'Dune' } }), api())).path).toBe('/play/tmdb-2');
    expect((await planResolution(res({ decision: 'ambiguous' }), api())).path).toBe('/search?q=dune');
    expect((await planResolution(res({ decision: 'none' }), api())).path).toBe('/search?q=dune');
    expect(await planResolution(res({ problem: 'Only 2 seasons.' }), api())).toEqual({ path: '/search?q=dune', say: 'Only 2 seasons.' });
    expect((await planResolution(res({ decision: 'resume', request: { title: '', mode: 'resume' } }), api())).path).toBe('/');
  });
});
