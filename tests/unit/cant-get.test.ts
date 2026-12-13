// Settings > Can't get (server/src/catalog/gaps.ts): titles nobody could supply, their cause, re-checks on a schedule and at once when
// an indexer / provider changes, "available now" when a copy turns up, the public Usenet search engine parse, and the one-line advice.
import { describe, expect, it } from 'vitest';
import { GapBook, matchPosts, parseBinsearch, recommend, binsearchQuery, type GapDeps, type GapRecord, type ProbeAnswer } from '../../server/src/catalog/gaps';
import { entryPath, hintText, providerName, statusText } from '../../web/src/pages/CantGetSection';

const H = 3_600_000;

function memStore() {
  const rows = new Map<string, { key: string; value: string; at: number }>();
  return {
    rows,
    load: () => [...rows.values()],
    save: (key: string, value: string, at: number) => void rows.set(key, { key, value, at }),
    remove: (key: string) => void rows.delete(key),
  };
}

function book(o: { answer?: (r: GapRecord) => ProbeAnswer | undefined; sources?: () => { indexers: string[]; providers: string[] }; store?: ReturnType<typeof memStore>; elsewhere?: GapDeps['elsewhere'] } = {}) {
  let t = Date.UTC(2026, 11, 12, 12);
  const probed: string[] = [];
  const store = o.store ?? memStore();
  let src = { indexers: ['NZBgeek', 'Usenet-Crawler'], providers: ['news.newshosting.com'] };
  const b = new GapBook({
    probe: async (r) => {
      probed.push(r.key);
      return o.answer ? o.answer(r) : { result: 'indexer' };
    },
    elsewhere: o.elsewhere,
    sources: async () => (o.sources ? o.sources() : src),
    store,
    now: () => t,
  });
  return {
    b,
    probed,
    store,
    advance: (ms: number) => (t += ms),
    setSources: (s: typeof src) => (src = s),
  };
}

const film = (id: number, title = `Film ${id}`, origin: 'tried' | 'sampled' = 'tried') => ({ key: `movie:${id}`, kind: 'movie' as const, title, year: 2001, tmdbId: id, origin, q: { kind: 'movie' as const, tmdbId: id, title, year: 2001 } });

describe('GapBook', () => {
  it('keeps a cause given by the search and re-checks a tried title every 6 hours', async () => {
    const w = book({ answer: () => ({ result: 'provider', detail: '3 copies listed, all taken down' }) });
    w.b.note({ ...film(1), cause: 'provider', detail: '3 copies listed, all taken down' });
    expect(await w.b.step()).toBe('idle'); // not due yet
    w.advance(6 * H + 1);
    expect(await w.b.step()).toBe('checked');
    expect(w.probed).toEqual(['movie:1']);
    const v = w.b.view();
    expect(v.counts.provider).toBe(1);
    expect(v.entries[0]).toMatchObject({ key: 'movie:1', status: 'provider', origin: 'tried' });
  });

  it('checks an unclassified entry at once and classifies it', async () => {
    const w = book({ answer: () => ({ result: 'lq-only', detail: 'Only low-quality copies are listed (2)' }) });
    w.b.note(film(2));
    expect(w.b.view().counts.checking).toBe(1);
    expect(await w.b.step()).toBe('checked');
    expect(w.b.view().counts).toMatchObject({ lqOnly: 1, checking: 0 });
  });

  it('flips to "available now" when a re-check finds a good copy, and drops it two weeks later', async () => {
    let alive = false;
    const w = book({ answer: () => (alive ? { result: 'available', detail: 'Film.3.2001.2160p.WEB-DL' } : { result: 'provider' }) });
    w.b.note({ ...film(3), cause: 'provider' });
    alive = true;
    w.advance(6 * H + 1);
    await w.b.step();
    const v = w.b.view();
    expect(v.counts).toMatchObject({ provider: 0, availableNow: 1 });
    expect(v.entries[0]).toMatchObject({ status: 'available' });
    w.advance(15 * 24 * H);
    await w.b.step();
    expect(w.b.view().entries).toHaveLength(0);
  });

  it('re-checks every entry as soon as an indexer or provider is added', async () => {
    const w = book();
    await w.b.refreshSources(true);
    for (const id of [10, 11, 12]) w.b.note({ ...film(id, `Film ${id}`, 'sampled'), cause: 'indexer' });
    w.advance(H);
    expect(await w.b.step()).toBe('idle'); // sampled entries wait a week
    w.setSources({ indexers: ['NZBgeek', 'Usenet-Crawler', 'DrunkenSlug'], providers: ['news.newshosting.com'] });
    w.advance(11 * 60_000); // sources are read at most every 10 minutes
    expect(await w.b.step()).toBe('checked');
    expect(await w.b.step()).toBe('checked');
    expect(await w.b.step()).toBe('checked');
    expect(w.probed.sort()).toEqual(['movie:10', 'movie:11', 'movie:12']);
    const v = w.b.view();
    expect(v.sources?.indexers).toContain('DrunkenSlug');
    expect(v.sourcesChangedAt).toBeTruthy();
  });

  it('an unanswerable check is no verdict: the entry backs off and keeps its cause', async () => {
    const w = book({ answer: () => undefined });
    w.b.note({ ...film(20), cause: 'indexer' });
    w.advance(6 * H + 1);
    expect(await w.b.step()).toBe('skipped');
    expect(w.b.view().entries[0]).toMatchObject({ status: 'indexer' });
    expect(await w.b.step()).toBe('idle'); // backed off 30 minutes
  });

  it('a person\'s try outranks a sample; a later find takes a sampled-only entry off quietly', async () => {
    const w = book();
    w.b.note({ ...film(30, 'Film 30', 'sampled'), cause: 'indexer' });
    w.b.note({ ...film(30), cause: 'indexer' });
    expect(w.b.view().entries[0]).toMatchObject({ origin: 'tried' });
    w.b.note(film(31, 'Film 31', 'sampled'));
    w.b.found('movie:31');
    expect(w.b.view().entries.map((e) => e.key)).toEqual(['movie:30']);
    w.b.found('movie:30');
    expect(w.b.view().entries[0]).toMatchObject({ status: 'available' });
  });

  it('survives a restart', async () => {
    const store = memStore();
    const a = book({ store });
    await a.b.refreshSources(true);
    a.b.note({ ...film(40), cause: 'provider' });
    const b = book({ store });
    expect(b.b.view().entries[0]).toMatchObject({ key: 'movie:40', status: 'provider' });
    expect(b.b.view().sources?.providers).toEqual(['news.newshosting.com']);
  });

  it('asks the public search engine about indexer gaps only when nothing else is due', async () => {
    const asked: string[] = [];
    const w = book({ elsewhere: async (r) => (asked.push(r.key), { at: 0, posts: 2, complete: 1, source: 'binsearch', sample: 'x' }) });
    w.b.note({ ...film(50), cause: 'indexer' });
    w.b.note({ ...film(51), cause: 'provider' });
    expect(await w.b.step()).toBe('checked');
    expect(asked).toEqual(['movie:50']);
    expect(w.probed).toEqual([]);
    expect(await w.b.step()).toBe('idle'); // asked weekly at most
    const v = w.b.view();
    expect(v.postedElsewhere).toBe(1);
    expect(v.recommendation.pick).toBe('indexer');
  });
});

describe('recommend', () => {
  const c = (x: Partial<{ indexer: number; provider: number; lqOnly: number; checking: number; availableNow: number }>) => ({ indexer: 0, provider: 0, lqOnly: 0, checking: 0, availableNow: 0, ...x });
  it('names the source that fills the most', () => {
    expect(recommend(c({ indexer: 5, provider: 2 }), 4).pick).toBe('indexer');
    const p = recommend(c({ indexer: 1, provider: 6 }), 1);
    expect(p.pick).toBe('provider');
    expect(p.text).toMatch(/cost money/);
    expect(recommend(c({ lqOnly: 3 }), 0).pick).toBe('none');
    expect(recommend(c({}), 0).text).toBe('Nothing missing right now.');
  });
});

describe('binsearch', () => {
  // the shape of a real result row (12 Dec 2026, search "Shoplifters 2018")
  const row = (subject: string, size: string, complete: boolean) =>
    `<tr><td class="break-keep">1<!-- -->.</td><td><input type="checkbox" class="mx-2" name="Nm"/></td><td><div class="flex flex-col"><a class="underline font-medium" href="/details/NmIz">${subject}</a><div class="flex flex-row"><span class="rounded-lg px-2 border bg-white">${size}</span><span class="rounded-lg px-2 border ${complete ? 'complete' : 'incomplete'} bg-gray-100">8<!-- --> <!-- -->${complete ? 'complete' : 'incomplete'} <!-- -->Files</span></div></div></td></tr>`;
  const html = `<table><tbody><tr><th></th><th>Subject</th></tr>${row('[1/9] - &quot;Shoplifters.2018.GBR.BluRay.Remux.1080p.AVC.DTS-HD.MA.5.1-decibeL.par2&quot; yEnc  17696', '28.72GB', true)}${row('&quot;Shoplifters.2018.sample.mkv&quot;', '40.1MB', true)}${row('Les.vieux.fourneaux.pdf.cbr - [05/18]', '152.52 MB', true)}${row('[3/40] - &quot;Shoplifters.2018.1080p.WEB.mkv&quot;', '4.2GB', false)}</tbody></table>`;

  it('reads subject, size and completeness', () => {
    const rows = parseBinsearch(html);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({ subject: expect.stringContaining('Shoplifters.2018.GBR.BluRay'), complete: true });
    expect(rows[0]!.bytes).toBeGreaterThan(28 * 1024 ** 3);
    expect(rows[3]!.complete).toBe(false);
  });

  it('keeps video-sized posts of the title only', () => {
    const r = { kind: 'movie' as const, title: 'Shoplifters', year: 2018, q: { kind: 'movie' as const } };
    const posts = matchPosts(parseBinsearch(html), r);
    expect(posts.map((p) => p.complete)).toEqual([true, false]);
    expect(binsearchQuery(r)).toBe('Shoplifters 2018');
    expect(binsearchQuery({ kind: 'episode', title: 'Northern Line S01E03', q: { kind: 'tv', season: 1, episode: 3 } })).toBe('Northern Line S01E03 S01E03');
  });
});

describe('Settings rows', () => {
  const e = { key: 'movie:1', kind: 'movie' as const, title: 'X', origin: 'tried' as const, since: '', tmdbId: 7 };
  it('word each cause plainly', () => {
    expect(statusText({ ...e, status: 'indexer', elsewhere: { posts: 1, complete: 1, source: 'binsearch' } })).toBe('Not listed · posted elsewhere');
    expect(statusText({ ...e, status: 'provider' })).toBe('Taken down');
    expect(statusText({ ...e, status: 'lq-only' })).toBe('Poor copies only');
    expect(hintText({ ...e, status: 'indexer', elsewhere: { posts: 0, complete: 0, source: 'binsearch' } })).toBe('No public post found either');
    expect(entryPath({ ...e, status: 'provider' })).toBe('/title/movie/tmdb-movie-7');
    expect(entryPath({ ...e, kind: 'episode', status: 'provider' })).toBeNull();
    expect(providerName('news.newshosting.com')).toBe('Newshosting');
    expect(providerName('eu.news.easynews.com')).toBe('Easynews');
  });
});
