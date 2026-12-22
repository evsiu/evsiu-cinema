// Download controls on title pages: what a press would save, the storage / limit guard, per-item state, who sees the controls,
// and that "whole season" / "get" wording exists only inside the Download menu / panel (never on tiles, rails or Home).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkPlan, canDownloadProfile, planDownload, smallerThatFits, stateFor, storageReserve, summarize } from '../../web/src/downloads/plan';
import type { LocalDownload } from '../../web/src/downloads/store';
import type { Episode, TitleDetail } from '../../shared/types';

const ep = (season: number, number: number, over: Partial<Episode> = {}): Episode => ({ id: `s${season}e${number}`, showId: 'show', season, number, title: `E${number}`, overview: '', runtimeMin: 40, still: { kind: 'url', url: 'x' }, availability: { state: 'ready' }, ...over });
const show = { id: 'show', kind: 'show', title: 'Show', seasons: [
  { number: 1, name: 'Season 1', availability: { state: 'ready' }, episodes: [ep(1, 1), ep(1, 2), ep(1, 3, { availability: { state: 'ondemand' } }), ep(1, 4, { airDate: '2999-01-01' })] },
  { number: 2, name: 'Season 2', availability: { state: 'ready' }, episodes: [ep(2, 1), ep(2, 2)] },
] } as unknown as TitleDetail;
const movie = { id: 'm', kind: 'movie', title: 'Film', runtimeMin: 120 } as unknown as TitleDetail;
const local = (titleId: string, episodeId: string | undefined, status: LocalDownload['status'], progress = 0): LocalDownload => ({ rec: { id: `${titleId}${episodeId}`, titleId, episodeId } as never, status, progress, bytesDone: 0, subs: [], audio: [], durationSec: 1, chapters: [], positionSec: 0, error: status === 'error' ? 'boom' : undefined });

describe('planDownload', () => {
  it('a film is one target sized from its runtime', () => {
    const p = planDownload(movie, { kind: 'movie' }, 'standard');
    expect(p.targets).toHaveLength(1);
    expect(p.bytes).toBeGreaterThan(2e9); // 2 h at 3 Mbps + audio
  });
  it('a season takes every aired episode; one not on the NAS is fetched there first; unaired ones are left out', () => {
    const p = planDownload(show, { kind: 'season', season: 1 }, 'small', Date.parse('2026-11-06'));
    expect(p.targets.map((t) => t.episodeId)).toEqual(['s1e1', 's1e2', 's1e3']);
    expect(p.targets.map((t) => !!t.fetch)).toEqual([false, false, true]);
    expect(p.notOnNas).toBe(1);
    expect(p.notOut).toBe(1);
  });
  it('a film not on the NAS is fetched first; an unavailable one is never offered', () => {
    expect(planDownload({ ...movie, availability: { state: 'ondemand' } } as TitleDetail, { kind: 'movie' }, 'small').targets[0]!.fetch).toBe(true);
    expect(planDownload({ ...movie, availability: { state: 'unavailable' } } as TitleDetail, { kind: 'movie' }, 'small').targets).toHaveLength(0);
  });
  it('"all" spans every season; one episode is just that one', () => {
    expect(planDownload(show, { kind: 'all' }, 'small').targets.map((t) => t.label)).toEqual(['S1 E1', 'S1 E2', 'S1 E3', 'S2 E1', 'S2 E2']);
    expect(planDownload(show, { kind: 'episode', episodeId: 's2e2' }, 'small').targets).toHaveLength(1);
  });
  it('quality changes the estimate', () => {
    expect(planDownload(show, { kind: 'all' }, 'high').bytes).toBeGreaterThan(planDownload(show, { kind: 'all' }, 'small').bytes);
  });
});

describe('checkPlan (never fill the device)', () => {
  const plan = planDownload(show, { kind: 'all' }, 'standard');
  it('allows a plan that leaves the reserve free, and when the browser cannot say', () => {
    expect(checkPlan(plan, { used: 0, quota: 100e9 }, 0).ok).toBe(true);
    expect(checkPlan(plan, null, 0).ok).toBe(true);
  });
  it('refuses a plan that would eat into the reserve', () => {
    const quota = 20e9;
    const v = checkPlan(plan, { used: quota - plan.bytes - storageReserve(quota) + 1, quota }, 0);
    expect(v.ok).toBe(false);
    expect(!v.ok && v.code).toBe('space');
  });
  it('the reserve is 1 GB or 5 %', () => {
    expect(storageReserve(10e9)).toBe(1e9);
    expect(storageReserve(100e9)).toBe(5e9);
  });
  it('refuses past the profile limit and an empty plan', () => {
    expect(checkPlan(plan, null, 28, 30)).toMatchObject({ ok: false, code: 'limit' });
    expect(checkPlan({ targets: [], bytes: 0, notOnNas: 2, notOut: 0 }, null, 0)).toMatchObject({ ok: false, code: 'nothing' });
  });
});

describe('state per film / episode', () => {
  const items = [local('show', 's1e1', 'done'), local('show', 's1e2', 'downloading', 0.4), local('show', 's2e1', 'error')];
  it('done / working / failed / none', () => {
    expect(stateFor(items, 'show', 's1e1').kind).toBe('done');
    expect(stateFor(items, 'show', 's1e2')).toMatchObject({ kind: 'working', progress: 0.4 });
    expect(stateFor(items, 'show', 's2e1')).toMatchObject({ kind: 'failed', error: 'boom' });
    expect(stateFor(items, 'show', 's2e2').kind).toBe('none');
  });
  it('a start the engine has no row for yet is working at 0', () => {
    expect(stateFor([], 'm', undefined, new Map([['m|', 'starting' as const]]))).toEqual({ kind: 'working', progress: 0 });
    expect(stateFor([], 'm', undefined, new Map([['m|', 'preparing' as const]]))).toEqual({ kind: 'working', progress: 0, phase: 'preparing' });
  });
  it('summarize counts', () => {
    expect(summarize(['s1e1', 's1e2', 's2e1', 's2e2'].map((e) => stateFor(items, 'show', e)))).toEqual({ done: 1, working: 1, paused: 0, failed: 1, total: 4 });
  });
  it('a paused copy says so, and whether it ran out of space', () => {
    const p = { ...local('show', 's2e2', 'paused', 0.5), reason: 'space' as const };
    expect(stateFor([p], 'show', 's2e2')).toEqual({ kind: 'paused', progress: 0.5, id: 'shows2e2', space: true });
  });
});

describe('smaller size offer when space runs short', () => {
  it('offers the best smaller quality that fits, or nothing', () => {
    const plan = planDownload(movie, { kind: 'movie' }, 'high');
    const quota = 100e9;
    const smallBytes = planDownload(movie, { kind: 'movie' }, 'small').bytes;
    const stdBytes = planDownload(movie, { kind: 'movie' }, 'standard').bytes;
    const roomFor = (n: number) => ({ quota, used: quota - storageReserve(quota) - n });
    expect(smallerThatFits(plan, 'high', roomFor(stdBytes))).toMatchObject({ quality: 'standard' });
    expect(smallerThatFits(plan, 'high', roomFor(smallBytes))).toMatchObject({ quality: 'small' });
    expect(smallerThatFits(plan, 'high', roomFor(smallBytes - 1))).toBeNull();
    expect(smallerThatFits(plan, 'small', roomFor(1e12))).toBeNull();
  });
});

describe('who sees Download', () => {
  it('regular and admin profiles yes; Kids and guests no', () => {
    expect(canDownloadProfile({ id: 'u-edison', isKids: false })).toBe(true);
    expect(canDownloadProfile({ id: 'u-kids', isKids: true })).toBe(false);
    expect(canDownloadProfile({ id: 'u-guest', isKids: false })).toBe(false);
    expect(canDownloadProfile({ id: 'x', isKids: false, isGuest: true })).toBe(false);
    expect(canDownloadProfile(null)).toBe(false);
  });
});

function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(f)) out.push(p);
  }
  return out;
}
describe('wording guard', () => {
  const files = walk('web/src').filter((f) => !f.includes('/mock/'));
  const re = /whole season|get (the )?season|get all\b|prepare season|download (the )?(whole|full) season|get whole/i;
  it('no "whole season / get season / prepare season" copy anywhere in the app', () => {
    const hits = files.filter((f) => re.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });
  it('"Download season" / "Download all" exist only in the show Download menu, and Title.tsx gates every control on canDownload', () => {
    const using = files.filter((f) => /Download (all|\$\{cur\.name\})|dl-menu-season|dl-menu-all/.test(readFileSync(f, 'utf8')));
    expect(using.map((f) => f.replace(/\\/g, '/'))).toEqual(['web/src/downloads/TitleDownloads.tsx']);
    const title = readFileSync('web/src/pages/Title.tsx', 'utf8');
    expect(title).toMatch(/canDownloadProfile\(profile\)/);
    expect(title).toMatch(/<DlProvider t=\{t\} enabled=\{canDownload\}/);
    for (const f of ['web/src/components/cards.tsx', 'web/src/components/Hero.tsx', 'web/src/pages/Home.tsx', 'web/src/components/SubtileLayer.tsx']) expect(readFileSync(f, 'utf8')).not.toMatch(/downloads\/|Download/);
  });
});
