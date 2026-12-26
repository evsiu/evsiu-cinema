// Edison, 26 Dec 2026: extended and director's cuts are on the film's own page, theatrical first (shared/cuts.ts, server/src/pipeline/cuts.ts)
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { playId } from '../../shared/cut-id';
import { baseTitleId, cutOfRelease, cutTitleId, parseCutId, withoutCut } from '../../shared/cuts';
import { cutKey, movieKey, parseCutKey, parseKey } from '../../shared/ledger';
import { effectivePrefs } from '../../shared/title-prefs';
import { Cuts, type CutsDeps, type CutStore } from '../../server/src/pipeline/cuts';
import type { Hit } from '../../server/src/pipeline/hedged-search';
import { parseTitleId } from '../../server/src/catalog/map';
import { asCut, cutNow } from '../../web/src/data/cuts';
import type { TitleDetail } from '../../shared/types';

describe('which version a release name says it is', () => {
  it.each([
    ['The.Lord.of.the.Rings.The.Fellowship.of.the.Ring.2001.EXTENDED.2160p.UHD.BluRay.x265-A', 'extended'],
    ['Kingdom.of.Heaven.2005.Directors.Cut.1080p.BluRay-B', 'directors'],
    ['Kingdom of Heaven (2005) Director’s Cut 1080p', 'directors'],
    ['Kingdom.of.Heaven.Directors.Cut.2005.1080p-B', 'directors'],
    ['Blade.Runner.The.Final.Cut.1982.2160p-C', 'final'],
    ['X-Men.Days.of.Future.Past.2014.The.Rogue.Cut.1080p-D', 'rogue'],
    ['Deadpool.2.2018.Super.Duper.Cut.1080p-E', 'superduper'],
    ['Avengers.Endgame.2019.Encore.1080p-F', 'encore'],
    ['Watchmen.2009.DC.1080p.BluRay-G', 'directors'],
    ['Alien.1979.Theatrical.Cut.2160p-H', 'theatrical'],
    ['Star.Wars.1977.Despecialized.Edition.1080p', 'fan'],
    ['Uncut.Gems.2019.1080p.BluRay-I', undefined],
    ['Avengers.Endgame.2019.2160p.BluRay-J', undefined],
    ['DC.League.of.Super-Pets.2022.1080p-K', undefined],
  ])('%s', (name, cut) => expect(cutOfRelease(name)).toBe(cut));

  it('a version named before the year is not part of the film’s name', () => {
    expect(withoutCut('kingdom of heaven directors cut')).toBe('kingdom of heaven');
    expect(withoutCut('blade runner the final cut')).toBe('blade runner');
    expect(withoutCut('uncut gems')).toBe('uncut gems');
  });

  it('ids and places: a version is never mistaken for the film', () => {
    const id = cutTitleId(120, 'extended');
    expect(parseCutId(id)).toEqual({ base: 'tmdb-movie-120', tmdbId: 120, cut: 'extended' });
    expect(parseTitleId(id)).toBeNull();
    expect(id).toMatch(/^[A-Za-z0-9_-]+$/); // what the TV apps accept as an id
    expect(baseTitleId(id)).toBe('tmdb-movie-120');
    expect(baseTitleId('tmdb-movie-120')).toBe('tmdb-movie-120');
    expect(baseTitleId('jf-aaaa')).toBe('jf-aaaa');
    expect(cutKey(120, 'extended')).not.toBe(movieKey(120));
    expect(parseCutKey(cutKey(120, 'extended'))).toEqual({ tmdb: 120, cut: 'extended' });
    expect(parseCutKey(movieKey(120))).toBeNull();
    expect(parseKey(cutKey(120, 'extended'))).toBeNull();
  });

  it('the film’s own audio choice goes for its other versions', () => {
    const s = { titlePrefs: { 'tmdb-movie-120': { audioLang: 'fr' } } } as unknown as Parameters<typeof effectivePrefs>[0];
    expect(effectivePrefs(s, cutTitleId(120, 'extended')).audioLang).toBe('fr');
  });
});

const NZB = '<nzb><file><segments><segment bytes="768000" number="1">a@b</segment></segments></file></nzb>';
const store = (m = new Map<string, string>()): CutStore & { m: Map<string, string> } => ({ m, all: () => [...m].map(([key, value]) => ({ key, value })), put: (k, v) => void m.set(k, v), remove: (k) => void m.delete(k) });
const hit = (title: string, n = title): Hit => ({ guid: n, indexerId: 1, title, size: 9e9, downloadUrl: `http://p/${encodeURIComponent(n)}`, source: 'prowlarr' }) as unknown as Hit;
const film = { tmdbId: 120, query: { kind: 'movie' as const, tmdbId: 120, title: 'Film', year: 2001 }, runtimeMin: 178 };

function rig(o: { hits?: string[]; broken?: RegExp; runtime?: (release: string) => number; copies?: CutStore; known?: CutStore } = {}) {
  const mount = mkdtempSync(join(tmpdir(), 'cuts-'));
  mkdirSync(join(mount, 'complete'));
  const sent: string[] = [];
  const slots: { name: string; status: string; release: string }[] = [];
  const deleted: string[] = [];
  const unlisted: ({ folders: string[] } | { keep: string[] })[] = [];
  let searches = 0;
  let last = '';
  let playing = { now: false, last: null as number | null };
  let now = Date.parse('2026-12-26T10:00:00Z');
  const known = o.known ?? store();
  const copies = o.copies ?? store();
  const fetchImpl = (async (url: string) => {
    const u = new URL(url);
    if (u.host === 'p') return (last = decodeURIComponent(u.pathname.slice(1)), new Response(NZB));
    const mode = u.searchParams.get('mode');
    if (u.searchParams.get('name') === 'delete') {
      deleted.push(`${mode}:${u.searchParams.get('value')}`);
      return Response.json({ status: true });
    }
    if (mode === 'addfile') {
      const name = u.searchParams.get('nzbname')!;
      sent.push(last);
      const bad = !!o.broken?.test(last);
      slots.push({ name, status: bad ? 'Failed' : 'Completed', release: last });
      if (!bad) {
        mkdirSync(join(mount, 'complete', name));
        writeFileSync(join(mount, 'complete', name, 'film.mkv'), 'x');
      }
      return Response.json({ nzo_ids: [`nzo-${slots.length}`] });
    }
    return Response.json({ history: { slots } });
  }) as unknown as typeof fetch;
  const d: CutsDeps = {
    fetchImpl, known, copies, sleep: async () => {}, now: () => now,
    hedge: { search: async () => (searches++, { hits: (o.hits ?? []).map((t) => hit(t)), complete: true, perIndexer: [], ms: 1, late: Promise.resolve([]) }) } as unknown as CutsDeps['hedge'],
    listItem: async (_root, folder) => { const s = slots.find((x) => x.name === folder)!; return { itemId: `item-${folder}`, runtimeSec: (o.runtime?.(s.release) ?? 228) * 60 }; },
    playing: async () => playing,
    unlist: async (x) => void unlisted.push(x),
  };
  const make = () => new Cuts({ enabled: true, prowlarr: { url: 'http://prowlarr', apiKey: 'k' }, altmount: { url: 'http://alt', apiKey: 'k' }, mount }, d);
  const settle = async (c: Cuts, cut: string) => { for (let i = 0; i < 200 && c.copy(120, cut)?.status === 'working'; i++) await new Promise((r) => setTimeout(r, 5)); };
  return { cuts: make(), make, mount, sent, deleted, unlisted, known, copies, settle, searches: () => searches, advance: (ms: number) => (now += ms), play: (p: typeof playing) => (playing = p) };
}
const LOTR = ['Film.2001.1080p.BluRay-A', 'Film.2001.EXTENDED.2160p.BluRay-B', 'Film.2001.EXTENDED.1080p.BluRay-C', 'Film.2001.UNRATED.720p-D'];

describe('which versions a film has', () => {
  it('only real choices, the film’s own first; one loose word is not a version', async () => {
    const r = rig();
    expect(r.cuts.pending(120)).toBe(true);
    await r.cuts.learn(120, LOTR.map((t) => hit(t)));
    expect(r.cuts.pending(120)).toBe(false);
    expect(r.cuts.list(120).map((c) => [c.label, c.titleId])).toEqual([['Theatrical', 'tmdb-movie-120'], ['Extended', 'tmdb-movie-120-extended']]);
    await r.cuts.learn(121, [hit('Film.2001.1080p-A'), hit('Film.2001.2160p-B')]);
    expect(r.cuts.list(121), 'one version: no choice').toEqual([]);
    expect(r.cuts.list(999), 'never looked at').toEqual([]);
  });

  it('a library file that is the extended one is called that, and the theatrical one is offered beside it', async () => {
    const r = rig();
    await r.cuts.learn(120, LOTR.map((t) => hit(t)));
    expect(r.cuts.list(120, 'extended').map((c) => [c.label, c.titleId])).toEqual([['Theatrical', 'tmdb-movie-120-theatrical'], ['Extended', 'tmdb-movie-120']]);
    expect(r.cuts.list(120, '').find((c) => c.titleId === 'tmdb-movie-120')?.label, 'longer, and its name says nothing').toBe('Longer version');
  });

  it('cinema recordings and fan edits are not versions', async () => {
    const r = rig();
    await r.cuts.learn(120, [hit('Film.2001.1080p.BluRay-A'), hit('Film.2001.EXTENDED.HDCAM.1080p-X'), hit('Film.2001.Fan.Edit.Extended.1080p-Y')]);
    expect(r.cuts.list(120)).toEqual([]);
  });

  it('a second look while one runs is the same look; a search that failed is not believed', async () => {
    const r = rig({ hits: LOTR });
    await Promise.all([r.cuts.look(film), r.cuts.look(film)]);
    expect(r.searches()).toBe(1);
    const none = rig({ hits: [] });
    await none.cuts.look(film);
    expect(none.cuts.pending(120)).toBe(true);
  });
});

describe('Play on another version', () => {
  it('fetches a copy of that version only, and survives a restart', async () => {
    const r = rig({ hits: LOTR });
    r.cuts.want(film, 'extended');
    r.cuts.want(film, 'extended');
    expect(r.cuts.event(120, 'extended').step).toBe('searching');
    await r.settle(r.cuts, 'extended');
    expect(r.sent).toEqual(['Film.2001.EXTENDED.2160p.BluRay-B']);
    expect(r.cuts.copy(120, 'extended')).toMatchObject({ status: 'ready', runtimeSec: 228 * 60 });
    expect(r.make().copy(120, 'extended')?.status).toBe('ready');
    expect([...r.copies.all(), ...r.known.all()].map((x) => x.value).join(), 'links carry a key: never stored').not.toContain('http');
  });

  it('a French copy of a Japanese film comes after one with subtitles for the viewer, and is still taken when it is the only one', async () => {
    const french = 'Film.2001.EXTENDED.MULTi.2160p.BluRay-FR';
    const take = async (hits: string[]) => {
      const r = rig({ hits });
      r.cuts.want({ ...film, market: { original: 'ja', yours: ['en'] } }, 'extended');
      await r.settle(r.cuts, 'extended');
      return r.sent;
    };
    expect(await take([french, 'Film.2001.EXTENDED.1080p.BluRay-C'])).toEqual(['Film.2001.EXTENDED.1080p.BluRay-C']);
    expect(await take([french])).toEqual([french]);
  });

  it('a broken copy is removed and the next one tried', async () => {
    const r = rig({ hits: LOTR, broken: /2160p/ });
    r.cuts.want(film, 'extended');
    await r.settle(r.cuts, 'extended');
    expect(r.sent).toEqual(['Film.2001.EXTENDED.2160p.BluRay-B', 'Film.2001.EXTENDED.1080p.BluRay-C']);
    expect(r.deleted).toContain('history:nzo-1');
    expect(r.unlisted, 'only the broken copy leaves Jellyfin').toHaveLength(1);
    expect(r.cuts.copy(120, 'extended')?.status).toBe('ready');
  });

  it('nothing works: says so, and Play tries again', async () => {
    const r = rig({ hits: LOTR, broken: /./ });
    r.cuts.want(film, 'extended');
    await r.settle(r.cuts, 'extended');
    expect(r.cuts.event(120, 'extended')).toMatchObject({ step: 'failed' });
    r.cuts.want(film, 'extended');
    expect(r.cuts.copy(120, 'extended')?.status).toBe('working');
    await r.settle(r.cuts, 'extended');
  });

  it('an unnamed copy is only the theatrical one when its length fits', async () => {
    const r = rig({ hits: ['Film.2001.2160p.BluRay-LONG', 'Film.2001.1080p.BluRay-OK', 'Film.2001.EXTENDED.1080p-C'], runtime: (t) => (t.includes('LONG') ? 228 : 178) });
    r.cuts.want(film, 'theatrical');
    await r.settle(r.cuts, 'theatrical');
    expect(r.cuts.copy(120, 'theatrical')?.release).toBe('Film.2001.1080p.BluRay-OK');
  });

  it('cancel stops it and leaves nothing behind', async () => {
    const r = rig({ hits: LOTR });
    r.cuts.want(film, 'extended');
    expect(r.cuts.cancel(120, 'extended')).toBe(true);
    for (let i = 0; i < 100 && r.cuts.copy(120, 'extended'); i++) await new Promise((x) => setTimeout(x, 5));
    expect(r.cuts.copy(120, 'extended')).toBeUndefined();
    expect(r.cuts.cancel(120, 'extended')).toBe(false);
  });

  it('leaves on the films’ clock, never while it plays', async () => {
    const r = rig({ hits: LOTR });
    r.cuts.want(film, 'extended');
    await r.settle(r.cuts, 'extended');
    const o = { idleDays: 0.5, unstartedDays: 1 };
    expect(await r.cuts.clean(o)).toHaveLength(0);
    r.advance(2 * 86_400_000);
    expect(r.unlisted.at(-1), 'the copy that is here stays listed').toEqual({ keep: [r.cuts.copy(120, 'extended')!.name] });
    r.play({ now: true, last: null });
    expect(await r.cuts.clean(o)).toHaveLength(0);
    r.play({ now: false, last: null });
    expect(await r.cuts.clean({ ...o, dry: true })).toHaveLength(1);
    expect(r.cuts.copy(120, 'extended')).toBeTruthy();
    const { name } = r.cuts.copy(120, 'extended')!;
    expect(await r.cuts.clean(o)).toHaveLength(1);
    expect(r.unlisted.slice(-2)).toEqual([{ folders: [name] }, { keep: [] }]);
    expect(r.cuts.copy(120, 'extended')).toBeUndefined();
    expect(r.deleted).toContain('history:nzo-1');
  });

  it('a deleted file is gone, a drive that is away is not', async () => {
    const r = rig({ hits: LOTR });
    r.cuts.want(film, 'extended');
    await r.settle(r.cuts, 'extended');
    const c = r.cuts.copy(120, 'extended')!;
    expect(await r.cuts.gone(c)).toBe(false);
    rmSync(c.path!);
    expect(await r.cuts.gone(c)).toBe(true);
    rmSync(r.mount, { recursive: true });
    expect(await r.cuts.gone(c)).toBe(false);
  });
});

describe('the page', () => {
  const t = { id: 'tmdb-movie-120', kind: 'movie', tmdbId: 120, title: 'Film', runtimeMin: 178, availability: { state: 'ready' }, user: { inMyList: true, progress: 0.2 }, cuts: [{ id: 'theatrical', label: 'Theatrical', titleId: 'tmdb-movie-120', runtimeMin: 178 }, { id: 'extended', label: 'Extended', titleId: 'tmdb-movie-120-extended', runtimeMin: 228, availability: { state: 'ondemand' }, user: { progress: 0.5 } }] } as unknown as TitleDetail;
  it('starts on the film’s own version, on the one being watched, or on the one picked', () => {
    expect(cutNow(t, '')?.id).toBe('theatrical');
    expect(cutNow({ ...t, cut: 'extended' }, '')?.id).toBe('extended');
    expect(cutNow({ ...t, cut: 'extended' }, 'theatrical')?.id).toBe('theatrical');
    expect(cutNow({ ...t, cuts: undefined }, 'extended')).toBeUndefined();
  });
  it('Play follows the version, with its own place and state', () => {
    expect(asCut(t, cutNow(t, 'extended'))).toMatchObject({ id: 'tmdb-movie-120-extended', runtimeMin: 228, availability: { state: 'ondemand' }, user: { inMyList: true, progress: 0.5 } });
    expect(asCut(t, cutNow(t, ''))).toBe(t);
    expect(playId({ ...t, cut: 'extended' })).toBe('tmdb-movie-120-extended');
    expect(playId(asCut({ ...t, cut: 'extended' }, t.cuts![0]))).toBe('tmdb-movie-120');
  });
});
