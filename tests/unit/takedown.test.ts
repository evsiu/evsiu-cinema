// The takedown pipeline (10 Dec 2026, Dune: Part Two: 60 of 61 copies DMCA'd, the live one a Dolby Vision copy without HDR fallback):
// deep scan past the top candidates, the Dolby Vision fallback (Edison's rule), the "taken down" status and the re-post watch.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DeadReleaseMemory, PROFILE_HELD_RUNG, ReleasePrefilter, TAKEN_DOWN_RUNG, prefilterConfigFromEnv, type ArrRelease } from '../../server/src/pipeline/release-prefilter';
import { dvOnlyRescue, lqRescue, releaseRes } from '../../server/src/pipeline/release-rank';
import { NotFoundBook, TAKEDOWN_WATCH_GAP, TAKEDOWN_WATCH_MS, ladderConfigFromEnv } from '../../server/src/pipeline/search-ladder';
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
// Edison (card): "Yes, as a last resort": its untouched WEB-DL / remux at full resolution, checked live first.
const LQ = { id: 40, name: 'LQ' };
const LQ_REJ = 'Custom Formats DD+ ATMOS, DV Boost, HDR, LQ have score -5500 below Movie\'s profile minimum 0';
const lqSpec = { title: 'Show.S01E03.2160p.WEB-DL.DV.HDR.H.265-AOC', rejected: true, rejections: [LQ_REJ], customFormats: [{ id: 41, name: 'DD+ ATMOS' }, { id: 42, name: 'HDR' }, LQ] };

describe('lqRescue (pure)', () => {
  const lq = (over: Partial<ArrRelease> = {}) => rel({ title: 'Clayface.2026.2160p.WEB-DL.DV.HDR.H.265-AOC', rejections: [LQ_REJ], customFormats: [{ id: 42, name: 'HDR' }, LQ], ...over });
  const approved = rel({ title: 'Clayface.2026.2160p.WEB-DL.HDR-BiOMA', rejected: false, rejections: [], customFormats: [] });
  it('a 2160p WEB-DL from an LQ group, rejected for its score alone, qualifies', () => {
    expect(lqRescue(lq(), [approved, lq()])).toBe(true);
    expect(lqRescue(lq({ title: 'x.2160p.WEB', quality: { quality: { name: 'WEBDL-2160p' } } } as Partial<ArrRelease>), [approved])).toBe(true);
    expect(lqRescue(lq({ customFormats: [DV, LQ] }), [approved])).toBe(true);
  });
  it('never an encode, a lower resolution, another rejection or bad format, torrent, approved or not-LQ', () => {
    expect(lqRescue(lq({ title: 'Clayface.2026.2160p.WEBRip.x265-AOC' }), [approved])).toBe(false);
    expect(lqRescue(lq({ title: 'x.2160p.WEB-DL', quality: { quality: { name: 'WEBRip-2160p' } } } as Partial<ArrRelease>), [approved])).toBe(false);
    expect(lqRescue(lq({ title: 'Clayface.2026.2160p.BluRay.x265-AOC' }), [approved])).toBe(false);
    expect(lqRescue(lq({ title: 'Clayface.2026.1080p.WEB-DL-AOC' }), [approved])).toBe(false);
    expect(lqRescue(lq({ rejections: [LQ_REJ, 'Quality not wanted in profile'] }), [approved])).toBe(false);
    expect(lqRescue(lq({ customFormats: [LQ, { id: 3, name: 'Language: Not Original' }] }), [approved])).toBe(false);
    expect(lqRescue(lq({ customFormats: [{ id: 42, name: 'HDR' }] }), [approved])).toBe(false);
    expect(lqRescue(lq({ protocol: 'torrent' }), [approved])).toBe(false);
    expect(lqRescue(lq({ rejected: false }), [approved])).toBe(false);
  });
});

describe('low-rated group rescue (Edison, 12 Dec 2026: yes, as a last resort)', () => {
  it('every approved copy dead: the live LQ 2160p WEB-DL is grabbed before a live 1080p', async () => {
    w.add(103, { title: 'Show.S01E03.2160p.WEB-DL.HDR-BiOMA', allDead: true });
    w.add(103, { title: 'Show.S01E03.2160p.WEB-DL.DV-C76', allDead: true });
    w.add(103, { title: 'Show.S01E03.1080p.WEB-DL-KyoGo' });
    const lq = w.add(103, lqSpec);
    const { pf } = build();
    const out = await pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, action: 'grabbed' });
    expect(w.grabbed.map((g) => g.guid)).toEqual([lq.guid]);
  });

  it('a live approved 2160p copy always wins', async () => {
    const ok = w.add(103, { title: 'Show.S01E03.2160p.WEB-DL.HDR-BiOMA' });
    w.add(103, lqSpec);
    const { pf } = build();
    await pf.searchAndGrab(REQ);
    expect(w.grabbed.map((g) => g.guid)).toEqual([ok.guid]);
  });

  it('an LQ encode (WEBRip) is never grabbed', async () => {
    w.add(103, { title: 'Show.S01E03.2160p.WEB-DL.HDR-BiOMA', allDead: true });
    w.add(103, { ...lqSpec, title: 'Show.S01E03.2160p.WEBRip.x265-AOC' });
    const { pf } = build();
    const out = await pf.searchAndGrab(REQ);
    expect(w.grabbed).toHaveLength(0);
    expect(out.action).not.toBe('grabbed');
  });

  it('a dead LQ copy is not grabbed either', async () => {
    w.add(103, { title: 'Show.S01E03.2160p.WEB-DL.HDR-BiOMA', allDead: true });
    w.add(103, { ...lqSpec, allDead: true });
    const { pf } = build();
    const out = await pf.searchAndGrab(REQ);
    expect(w.grabbed).toHaveLength(0);
    expect(out.action).not.toBe('grabbed');
  });

  it('LADDER_LQ_RESCUE=off: not grabbed', async () => {
    expect(prefilterConfigFromEnv({ LADDER_LQ_RESCUE: 'off' }).lqRescue).toBe(false);
    expect(prefilterConfigFromEnv({}).lqRescue).toBe(true);
    expect(ladderConfigFromEnv({ LADDER_LQ_RESCUE: 'off' }).lqRescue).toBe(false);
    expect(ladderConfigFromEnv({}).lqRescue).toBe(true);
    w.add(103, { title: 'Show.S01E03.2160p.WEB-DL.HDR-BiOMA', allDead: true });
    w.add(103, lqSpec);
    const { pf } = build({}, { lqRescue: false });
    await pf.searchAndGrab(REQ);
    expect(w.grabbed).toHaveLength(0);
  });

  it('a profile-held ladder result is not reported as taken down', async () => {
    for (let n = 0; n < 3; n++) w.add(103, { title: `Show.S01E03.dead${n}-G${n}`, allDead: true });
    const notes: string[][] = [];
    const { pf } = build();
    const done = new Promise<void>((resolve) => {
      pf.attach({
        ladder: { enabled: true, run: async () => ({ found: false, rungs: ['alt-titles:empty', PROFILE_HELD_RUNG], ms: 1 }) },
        notFound: { note: (_k: string, r: string[]) => { notes.push(r); return { key: _k, since: 0, lastTry: 0, tries: 1, rungs: r }; } } as never,
        onLadderDone: () => resolve(),
      });
    });
    await pf.searchAndGrab({ ...REQ, background: true, noteKey: 'k1' });
    await done;
    await new Promise((r) => setTimeout(r, 50));
    expect(notes[0]).toContain(PROFILE_HELD_RUNG);
    expect(notes[0]).not.toContain(TAKEN_DOWN_RUNG);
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
