// The takedown pipeline (10 Dec 2026, Dune: Part Two: 60 of 61 copies DMCA'd, the live one a Dolby Vision copy without HDR fallback):
// deep scan past the top candidates, the Dolby Vision fallback (Edison's rule), the "taken down" status and the re-post watch.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DeadReleaseMemory, INDEXERS_PAUSED_RUNG, LQ_SKIPPED_RUNG, ReleasePrefilter, TAKEN_DOWN_RUNG, prefilterConfigFromEnv, type ArrRelease } from '../../server/src/pipeline/release-prefilter';
import { dvOnlyRescue, lqSkipped, releaseRes } from '../../server/src/pipeline/release-rank';
import { NotFoundBook, TAKEDOWN_WATCH_GAP, TAKEDOWN_WATCH_MS } from '../../server/src/pipeline/search-ladder';
import { triageConfigFromEnv, triageSig } from '../../server/src/pipeline/release-triage';
import { SONARR, World } from '../pipeline/world';

const DV = { id: 30, name: 'DV (w/o HDR fallback)' };
const CF_REJ = 'Custom Formats DV, DV (w/o HDR fallback), FLUX have score -10000 below Movie\'s profile minimum 0';
const rel = (over: Partial<ArrRelease>): ArrRelease => ({ guid: 'g', indexerId: 1, title: 'Dune.Part.Two.2024.2160p.WEB-DL.DV.H.265-FLUX', protocol: 'usenet', rejected: true, rejections: [CF_REJ], customFormats: [DV, { id: 1, name: 'FLUX' }], ...over });

describe('dvOnlyRescue (pure)', () => {
  const remux = rel({ title: 'Dune.Part.Two.2024.2160p.UHD.BluRay.REMUX.HDR-FGT', rejected: false, rejections: [], customFormats: [] });
  it('a 2160p DV-only copy rejected for its format score alone qualifies at the best resolution', () => {
    expect(dvOnlyRescue(rel({}), [remux, rel({})])).toBe(true);
  });
  it('never when anything else is wrong: another rejection, a bad format, no DV format, a lower resolution, torrent, approved', () => {
    expect(dvOnlyRescue(rel({ rejections: [CF_REJ, 'Quality not wanted in profile'] }), [rel({})])).toBe(false);
    expect(dvOnlyRescue(rel({ customFormats: [DV, { id: 2, name: 'LQ' }] }), [rel({})])).toBe(false);
    expect(dvOnlyRescue(rel({ customFormats: [DV, { id: 3, name: 'Language: Not Original' }] }), [rel({})])).toBe(false);
    expect(dvOnlyRescue(rel({ customFormats: [{ id: 4, name: 'x265 (HD)' }] }), [rel({})])).toBe(false);
    expect(dvOnlyRescue(rel({ title: 'Dune.Part.Two.2024.1080p.WEB-DL.DV-X' }), [remux])).toBe(false);
    expect(dvOnlyRescue(rel({ protocol: 'torrent' }), [])).toBe(false);
    expect(dvOnlyRescue(rel({ rejected: false }), [])).toBe(false);
  });
  it('resolution comes from the arr parse first, then the title', () => {
    expect(releaseRes({ title: 'x.1080p', quality: { quality: { name: 'WEBDL-2160p' } } })).toBe(2160);
    expect(releaseRes({ title: 'x.720p.y' })).toBe(720);
    expect(releaseRes({ title: 'no resolution' })).toBe(0);
  });
});

let w: World;
beforeEach(async () => { w = new World(); await w.start(); });
afterEach(async () => { await w.stop(); });

const REQ = { kind: 'sonarr' as const, app: 'sonarr', e: SONARR, seriesId: 7, itemId: 103, label: 'Show S01E03' };
const build = (over: Parameters<World['triage']>[0] = {}, pcfgOver: Record<string, unknown> = {}) => {
  const audits: { action: string; ok?: boolean; detail?: Record<string, unknown> }[] = [];
  const { triage } = w.triage(over, { audit: { add: (e) => void audits.push(e) } });
  const pcfg = { ...prefilterConfigFromEnv({}), refreshMs: 0, ...pcfgOver };
  const pf = new ReleasePrefilter(pcfg, { fetchImpl: w.fetchImpl, memory: new DeadReleaseMemory(pcfg), triage, audit: { add: (e) => void audits.push(e) } });
  return { pf, triage, audits };
};

describe('deep scan after a takedown', () => {
  it('top 9 dead: the scan goes on (newest upload first) and grabs the one live copy further down', async () => {
    for (let n = 0; n < 14; n++) w.add(103, { title: `Show.S01E03.2160p.dead${n}-G${n}`, allDead: true, ageHours: 500 + n });
    const live = w.add(103, { title: 'Show.S01E03.2160p.repost-NEW', ageHours: 2 });
    const { pf, audits } = build();
    const out = await pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, action: 'grabbed' });
    expect(w.grabbed.map((g) => g.guid)).toEqual([live.guid]);
    expect(audits.find((a) => a.action === 'release.prefilter.deep-scan')).toMatchObject({ ok: true });
  });

  it('the deep scan keeps the quality order: a live 2160p beats a live 1080p found in the same scan', async () => {
    for (let n = 0; n < 9; n++) w.add(103, { title: `Show.S01E03.2160p.dead${n}-G${n}`, allDead: true });
    const uhd = w.add(103, { title: 'Show.S01E03.2160p.old-A', ageHours: 300 });
    w.add(103, { title: 'Show.S01E03.1080p.new-B', ageHours: 1 });
    const { pf } = build({ deepTopN: 4 });
    await pf.searchAndGrab(REQ);
    expect(w.grabbed.map((g) => g.guid)).toEqual([uhd.guid]);
  });

  it('the deep scan keeps the quality order even when the live 2160p answers last (slow NZB, past the grace wait)', async () => {
    for (let n = 0; n < 9; n++) w.add(103, { title: `Show.S01E03.2160p.dead${n}-G${n}`, allDead: true });
    const uhd = w.add(103, { title: 'Show.S01E03.2160p.old-A', ageHours: 300, nzbDelayMs: 700 });
    w.add(103, { title: 'Show.S01E03.1080p.new-B', ageHours: 1 });
    const { pf } = build({ deepTopN: 4 });
    await pf.searchAndGrab(REQ);
    expect(w.grabbed.map((g) => g.guid)).toEqual([uhd.guid]);
  });

  it('every 2160p copy dead, more than the first window holds: the live 1080p is grabbed in the same search, no 2160p grab (11 Dec 2026, Clayface)', async () => {
    for (let n = 0; n < 13; n++) w.add(103, { title: `Show.S01E03.2160p.dead${n}-G${n}`, allDead: true, ageHours: 50 + n });
    const hd = w.add(103, { title: 'Show.S01E03.1080p.WEB-DL-OLD', ageHours: 400 });
    w.add(103, { title: 'Show.S01E03.720p.WEB-DL-NEW', ageHours: 1 });
    const { pf } = build({ deepTopN: 6 });
    const out = await pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, action: 'grabbed' });
    expect(w.grabbed.map((g) => g.guid)).toEqual([hd.guid]);
  });

  it('TRIAGE_DEEP_MAX=0 turns it off (the old 9-candidate stop)', async () => {
    expect(triageConfigFromEnv({ TRIAGE_DEEP_MAX: '0' }).deepMax).toBe(0);
    expect(triageConfigFromEnv({}).deepMax).toBe(30);
    for (let n = 0; n < 9; n++) w.add(103, { title: `Show.S01E03.dead${n}-G${n}`, allDead: true });
    w.add(103, { title: 'Show.S01E03.live-L' });
    const { pf } = build({ deepMax: 0 });
    const out = await pf.searchAndGrab(REQ);
    expect(out.action).not.toBe('grabbed');
    expect(w.grabbed).toHaveLength(0);
  });
});

describe('Dolby Vision fallback (Edison, 10 Dec 2026: use it automatically)', () => {
  const dvSpec = { title: 'Show.S01E03.2160p.WEB-DL.DV.H.265-FLUX', rejected: true, rejections: [CF_REJ], customFormats: [DV] };

  it('every 2160p copy dead: the DV-only 2160p copy is grabbed before a live 1080p one', async () => {
    w.add(103, { title: 'Show.S01E03.2160p.REMUX.HDR-A', allDead: true });
    w.add(103, { title: 'Show.S01E03.2160p.WEB.HDR-B', allDead: true });
    w.add(103, { title: 'Show.S01E03.1080p.WEB-C' });
    const dv = w.add(103, dvSpec);
    const { pf } = build();
    const out = await pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, action: 'grabbed' });
    expect(w.grabbed.map((g) => g.guid)).toEqual([dv.guid]);
  });

  it('a live HDR 2160p copy always wins over the DV-only one', async () => {
    const hdr = w.add(103, { title: 'Show.S01E03.2160p.WEB.HDR-B' });
    w.add(103, dvSpec);
    const { pf } = build();
    await pf.searchAndGrab(REQ);
    expect(w.grabbed.map((g) => g.guid)).toEqual([hdr.guid]);
  });

  it('LADDER_DV_ONLY=off: never grabbed, the live 1080p is', async () => {
    expect(prefilterConfigFromEnv({ LADDER_DV_ONLY: 'off' }).dvOnly).toBe(false);
    w.add(103, { title: 'Show.S01E03.2160p.REMUX.HDR-A', allDead: true });
    const hd = w.add(103, { title: 'Show.S01E03.1080p.WEB-C' });
    w.add(103, dvSpec);
    const { pf } = build({}, { dvOnly: false });
    await pf.searchAndGrab(REQ);
    expect(w.grabbed.map((g) => g.guid)).toEqual([hd.guid]);
  });

  it('a dead DV-only copy is not grabbed either', async () => {
    w.add(103, { title: 'Show.S01E03.2160p.REMUX.HDR-A', allDead: true });
    w.add(103, { ...dvSpec, allDead: true });
    const { pf } = build();
    const out = await pf.searchAndGrab(REQ);
    expect(w.grabbed).toHaveLength(0);
    expect(out.action).not.toBe('grabbed');
  });
});

// 12 Dec 2026, Clayface: every approved copy taken down; the one live 4K copy (AOC Hybrid WEB-DL DV) sat on Radarr's LQ list.
// Edison: a known bad release group is never trusted, so it is not fetched; the answer says it was skipped.
const LQ = { id: 40, name: 'LQ' };
const LQ_REJ = 'Custom Formats DD+ ATMOS, DV Boost, HDR, LQ have score -5500 below Movie\'s profile minimum 0';
const lqSpec = { title: 'Show.S01E03.2160p.WEB-DL.DV.HDR.H.265-AOC', rejected: true, rejections: [LQ_REJ], customFormats: [{ id: 41, name: 'DD+ ATMOS' }, { id: 42, name: 'HDR' }, LQ] };

describe('known low-quality groups (Edison, 12 Dec 2026: never trust them)', () => {
  it('lqSkipped marks a refused copy with the LQ format only', () => {
    expect(lqSkipped(rel({ rejections: [LQ_REJ], customFormats: [LQ] }))).toBe(true);
    expect(lqSkipped(rel({ rejected: false, rejections: [], customFormats: [LQ] }))).toBe(false);
    expect(lqSkipped(rel({}))).toBe(false);
  });

  it('every approved copy dead: the live LQ 4K WEB-DL is never grabbed, not even its NZB is fetched', async () => {
    w.add(103, { title: 'Show.S01E03.2160p.WEB-DL.HDR-BiOMA', allDead: true });
    w.add(103, { title: 'Show.S01E03.2160p.WEB-DL.DV-C76', allDead: true });
    w.add(103, lqSpec);
    const { pf } = build();
    const out = await pf.searchAndGrab(REQ);
    expect(w.grabbed).toHaveLength(0);
    expect(out.action).not.toBe('grabbed');
  });

  it('a live approved 1080p is grabbed instead of the LQ 4K copy', async () => {
    w.add(103, { title: 'Show.S01E03.2160p.WEB-DL.HDR-BiOMA', allDead: true });
    const hd = w.add(103, { title: 'Show.S01E03.1080p.WEB-DL-KyoGo' });
    w.add(103, lqSpec);
    const { pf } = build();
    await pf.searchAndGrab(REQ);
    expect(w.grabbed.map((g) => g.guid)).toEqual([hd.guid]);
  });

  it('a takedown with LQ copies left keeps the re-post watch and notes that they were skipped', async () => {
    for (let n = 0; n < 3; n++) w.add(103, { title: `Show.S01E03.dead${n}-G${n}`, allDead: true });
    const notes: string[][] = [];
    const { pf } = build();
    const done = new Promise<void>((resolve) => {
      pf.attach({
        ladder: { enabled: true, run: async () => ({ found: false, rungs: ['alt-titles:empty', LQ_SKIPPED_RUNG], ms: 1 }) },
        notFound: { note: (_k: string, r: string[]) => { notes.push(r); return { key: _k, since: 0, lastTry: 0, tries: 1, rungs: r }; } } as never,
        onLadderDone: () => resolve(),
      });
    });
    await pf.searchAndGrab({ ...REQ, background: true, noteKey: 'k1' });
    await done;
    await new Promise((r) => setTimeout(r, 50));
    expect(notes[0]).toEqual(expect.arrayContaining([LQ_SKIPPED_RUNG, TAKEN_DOWN_RUNG]));
  });
});

describe('"taken down" answer and the re-post watch', () => {
  it('every copy dead: a background request ends not-found with the taken-down rung and never hands it to the arr\'s blind search', async () => {
    for (let n = 0; n < 3; n++) w.add(103, { title: `Show.S01E03.dead${n}-G${n}`, allDead: true });
    const notes: string[][] = [];
    const { pf } = build();
    const done = new Promise<void>((resolve) => {
      pf.attach({
        ladder: { enabled: true, run: async () => ({ found: false, rungs: ['alt-titles:empty'], ms: 1 }) },
        notFound: { note: (_k: string, r: string[]) => { notes.push(r); return { key: _k, since: 0, lastTry: 0, tries: 1, rungs: r }; } } as never,
        onLadderDone: () => resolve(),
      });
    });
    const out = await pf.searchAndGrab({ ...REQ, background: true, noteKey: 'k1' });
    expect(out.action).toBe('ladder-running');
    await done;
    await new Promise((r) => setTimeout(r, 50));
    expect(notes[0]).toContain(TAKEN_DOWN_RUNG);
    expect(w.calls.filter((c) => c.method === 'POST' && c.path === '/api/v3/command')).toHaveLength(0);
  });

  it('a retry that saw only part of the list keeps "low-quality copies skipped" while it is still a takedown', () => {
    const book = new NotFoundBook({ retryMs: [120_000] });
    book.note('k', ['soft-rejected:empty', LQ_SKIPPED_RUNG, TAKEN_DOWN_RUNG]);
    expect(book.note('k', ['soft-rejected:empty', TAKEN_DOWN_RUNG]).rungs).toEqual(expect.arrayContaining([LQ_SKIPPED_RUNG, TAKEN_DOWN_RUNG]));
    expect(book.note('k', ['alt-titles:empty']).rungs).toEqual(['alt-titles:empty']);
  });

  it('a takedown is re-searched every 6 h for a week after the quick retries; a plain not-found is not', () => {
    let now = 1_000_000;
    const book = new NotFoundBook({ retryMs: [120_000, 600_000, 3_600_000] }, undefined, () => now);
    book.note('td', ['alt-titles:empty', TAKEN_DOWN_RUNG]);
    book.note('nf', ['alt-titles:empty']);
    for (const gap of [120_000, 600_000, 3_600_000]) {
      now += gap;
      expect(book.retryDue('td')).toBe(true);
      book.note('td', [TAKEN_DOWN_RUNG]);
      book.note('nf', ['alt-titles:empty']);
    }
    now += TAKEDOWN_WATCH_GAP - 1;
    expect(book.retryDue('td')).toBe(false);
    now += 1;
    expect(book.retryDue('td')).toBe(true);
    expect(book.retryDue('nf')).toBe(false);
    expect(book.watched().map((r) => r.key)).toEqual(['td']);
    // still kept after a day (a plain not-found is forgotten), gone after the week
    now += 86_400_000;
    expect(book.get('nf')).toBeUndefined();
    expect(book.get('td')).toBeDefined();
    now += TAKEDOWN_WATCH_MS;
    expect(book.get('td')).toBeUndefined();
  });

  it('triage sigs of deep-scanned copies are cached dead, so a re-search costs no NZB fetch for them', async () => {
    const dead = w.add(103, { title: 'Show.S01E03.dead-X', allDead: true });
    const { pf, triage } = build();
    await pf.searchAndGrab(REQ);
    expect(triage.cache.get(triageSig({ guid: dead.guid }))?.verdict).toBe('dead');
  });
});

describe('the app owns film searches (MOVIE_SEARCH_OWNER=app, 10 Dec 2026: Frankenweenie in Spanish)', () => {
  it('off by default (Seerr searches); "app" turns it on', async () => {
    const { appOwnsMovieSearch } = await import('../../server/src/catalog/catalog');
    expect(appOwnsMovieSearch({})).toBe(false);
    expect(appOwnsMovieSearch({ MOVIE_SEARCH_OWNER: 'app' })).toBe(true);
  });

  it('autoSearch starts the arr search only when the arr has grabbed nothing since the request', async () => {
    const { pf } = build();
    const commands = () => w.calls.filter((c) => c.method === 'POST' && c.path === '/api/v3/command').length;
    // (the fake arr has no /command endpoint: the call is recorded, its answer is an error)
    await pf.autoSearch({ ...REQ, startedAt: Date.now() }).catch(() => undefined);
    expect(commands()).toBe(1);
    // the arr grabbed something itself since the request (its history says so): no second search
    pf.arrGrabbedSince = async () => true;
    await pf.autoSearch({ ...REQ, startedAt: Date.now() }).catch(() => undefined);
    expect(commands()).toBe(1);
  });
});

describe('broken copies (13 Dec 2026 live batch: The Terror, Night Tide)', () => {
  it('a re-post of a grabbed upload (same size to the MB, other guid and name) counts as grabbed before', () => {
    const { pf } = build();
    pf.noteGrab('k', { guid: 'g1', title: 'Night.Tide.1961.1080p.BluRay-PHOBOS', size: 7_044_754_620 });
    expect(pf.grabbedBefore('k', { guid: 'g2', title: 'Night Tide 1961 1080p BluRay x264-PHOBOS', size: 7_044_900_000 })).toBe(true);
    expect(pf.grabbedBefore('k', { guid: 'g3', title: 'Night.Tide.1961.BDRip-MARS', size: 959_000_000 })).toBe(false);
    expect(pf.grabbedBefore('other', { guid: 'g2', size: 7_044_754_620 })).toBe(false);
  });
  it('"copies broken" is watched for re-posts like a takedown', async () => {
    const { COPIES_BROKEN_RUNG } = await import('../../server/src/pipeline/release-prefilter');
    let now = 1_000_000;
    const book = new NotFoundBook({ retryMs: [120_000] }, undefined, () => now);
    book.note('b', ['id-late:empty', COPIES_BROKEN_RUNG]);
    now += 120_000;
    expect(book.retryDue('b')).toBe(true);
    book.note('b', [COPIES_BROKEN_RUNG]);
    now += TAKEDOWN_WATCH_GAP;
    expect(book.retryDue('b')).toBe(true);
    expect(book.watched().map((r) => r.key)).toEqual(['b']);
  });
});

describe('Clayface, 14 Dec 2026: live copies the Play search could not see, unknowns mixed with dead ones', () => {
  it('some copies dead and the rest unknown: the deep scan runs and grabs a live copy further down, never an unknown one blind', async () => {
    // the normal pass: 4 dead + 5 whose NZB download fails (unknown); the live copy is 15th
    for (let n = 0; n < 4; n++) w.add(103, { title: `Show.S01E03.2160p.dead${n}-G${n}`, allDead: true, ageHours: 500 + n });
    for (let n = 0; n < 5; n++) w.add(103, { title: `Show.S01E03.2160p.flaky${n}-F${n}`, nzbStatus: 500, ageHours: 400 + n });
    for (let n = 0; n < 5; n++) w.add(103, { title: `Show.S01E03.2160p.gone${n}-H${n}`, allDead: true, ageHours: 300 + n });
    const live = w.add(103, { title: 'Show.S01E03.2160p.repost-NEW', ageHours: 3 });
    const { pf, audits } = build();
    const out = await pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, action: 'grabbed' });
    expect(w.grabbed.map((g) => g.guid)).toEqual([live.guid]);
    expect(audits.find((a) => a.action === 'release.prefilter.deep-scan')).toMatchObject({ ok: true });
  });

  it('dead + unknown and nothing live further down: the unknown copy is still the last resort (as before)', async () => {
    for (let n = 0; n < 3; n++) w.add(103, { title: `Show.S01E03.2160p.dead${n}-G${n}`, allDead: true });
    const flaky = w.add(103, { title: 'Show.S01E03.2160p.flaky-F', nzbStatus: 500 });
    const { pf } = build();
    await pf.searchAndGrab(REQ);
    expect(w.grabbed.map((g) => g.guid)).toEqual([flaky.guid]);
  });

  it('a copy checked healthy earlier for the title is grabbed at Play even when the arr\'s list lacks it and its indexer now refuses downloads', async () => {
    // the arr only lists taken-down copies (its other indexer is disabled); the live re-post sits on the other indexer only
    for (let n = 0; n < 4; n++) w.add(103, { title: `Show.S01E03.2160p.dead${n}-G${n}`, allDead: true });
    const other = w.add(999, { title: 'Show.S01E03.2160p.WEB-DL-XEBEC', indexerId: 2 });
    const { triage, audits } = build();
    // checked healthy earlier (resolve-ahead / the Can't get re-check) under the title's key
    const c = { sig: triageSig({ guid: other.guid }), guid: other.guid, indexerId: 2, title: other.title, rank: 0, downloadUrl: other.dl, source: 'prowlarr' as const, indexer: 'Usenet-Crawler' };
    const first = await triage.select([c], { shelfKey: 'tv:77:1:3' });
    expect(first.pick?.sig).toBe(c.sig);
    expect(triage.shelved('tv:77:1:3').map((x) => x.guid)).toEqual([other.guid]);
    // since then: the indexer answers 429 (its download cap), and the NZB triage held has passed its 15 min
    other.spec.nzbStatus = 429;
    const pcfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
    const pf2 = new ReleasePrefilter(pcfg, { fetchImpl: w.fetchImpl, memory: new DeadReleaseMemory(pcfg), triage, audit: { add: (e) => void audits.push(e) }, localNzb: { urlFor: async () => null, freshUrlFor: (sig) => `http://bff:8473/api/hooks/nzb-fresh/${sig}.nzb?token=t` } });
    w.freshFetch = async (url) => triage.freshNzb(/nzb-fresh\/([0-9a-f]+)\.nzb/.exec(url)![1]!);
    (triage as unknown as { nzbs: Map<string, unknown> }).nzbs.clear();
    const out = await pf2.searchAndGrab({ ...REQ, resolveKey: 'tv:77:1:3' });
    expect(out).toMatchObject({ handled: true, action: 'grabbed' });
    expect(w.grabbed.map((g) => g.guid)).toEqual([other.guid]);
    // handed over from the shelf: no download from the refusing indexer
    expect(w.handoffs).toEqual([other.guid]);
    expect(audits.find((a) => a.action === 'release.prefilter.shelf')).toMatchObject({ ok: true, detail: expect.objectContaining({ added: 1 }) });
    w.freshFetch = undefined;
  });

  it('the shelf keeps quality order: a known live 2160p goes after the list\'s 2160p copies and before its 1080p ones; dead marks drop it', async () => {
    const hd = w.add(103, { title: 'Show.S01E03.1080p.WEB-DL-NTb' });
    w.add(103, { title: 'Show.S01E03.2160p.dead-G', allDead: true });
    const uhd = w.add(999, { title: 'Show.S01E03.2160p.WEB-DL-XEBEC', indexerId: 2 });
    const { pf, triage } = build();
    const c = { sig: triageSig({ guid: uhd.guid }), guid: uhd.guid, indexerId: 2, title: uhd.title, rank: 0, downloadUrl: uhd.dl, source: 'prowlarr' as const };
    await triage.select([c], { shelfKey: 'tv:77:1:3' });
    await pf.searchAndGrab({ ...REQ, resolveKey: 'tv:77:1:3' });
    expect(w.grabbed.map((g) => g.guid)).toEqual([uhd.guid]);
    expect(w.grabbed.map((g) => g.guid)).not.toContain(hd.guid);
    triage.markDead(c.sig, 'AltMount: total size is zero');
    expect(triage.shelved('tv:77:1:3')).toEqual([]);
  });
});

describe('an indexer paused during the search (14 Dec 2026, Clayface: Usenet-Crawler at its daily limit)', () => {
  const run = async (paused: string[] | null) => {
    for (let n = 0; n < 3; n++) w.add(103, { title: `Show.S01E03.2160p.dead${n}-G${n}`, allDead: true });
    const { pf, audits } = build();
    const book = new NotFoundBook({ retryMs: [120_000] });
    let outcome: { rungs?: string[] } | undefined;
    const done = new Promise<void>((resolve) => {
      pf.attach({
        ladder: { enabled: true, run: async () => ({ found: false, rungs: ['alt-titles:empty'], ms: 1 }) },
        notFound: book,
        indexersPaused: async () => paused,
        onLadderDone: (_r, o) => { outcome = o; resolve(); },
      });
    });
    await pf.searchAndGrab({ ...REQ, background: true, noteKey: 'k1' });
    await done;
    return { outcome: outcome!, audits, book };
  };
  it('every listed copy dead but an indexer was out: the paused rung is noted (the status does not say "taken down") and the item is watched', async () => {
    const { outcome, audits, book } = await run(['Usenet-Crawler']);
    expect(outcome.rungs).toContain(INDEXERS_PAUSED_RUNG);
    expect(w.grabbed).toEqual([]);
    expect(audits.find((a) => a.action === 'release.prefilter.not-found')?.detail).toMatchObject({ indexersPaused: ['Usenet-Crawler'] });
    expect(book.watched().map((r) => r.key)).toEqual(['k1']);
  });
  it('no indexer out: the plain takedown, as before', async () => {
    const { outcome } = await run(null);
    expect(outcome.rungs).toContain(TAKEN_DOWN_RUNG);
    expect(outcome.rungs).not.toContain(INDEXERS_PAUSED_RUNG);
  });
});
