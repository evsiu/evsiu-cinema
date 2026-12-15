// Re-post watch from the indexers' newest-releases feeds (repost-feed.ts). 15 Dec 2026: taken-down titles were only searched again every 6 h,
// and the arrs' RSS sync is off (the app owns searches), so a re-post on NZBgeek could sit unseen for hours. These cover the feed parse, that
// nothing is read while no title is watched, that a matching new listing starts the search once (and an old or seen one does not), paging
// until the last read, the read gap, errors, and the budget.
import { describe, expect, it } from 'vitest';
import { RepostFeed, parseFeed, repostFeedConfigFromEnv, type FeedRow, type WatchItem } from '../../server/src/pipeline/repost-feed';

const T0 = Date.parse('2026-12-15T05:00:00Z');
const item = (title: string, at: number, guid = `g-${title}-${at}`): string =>
  `<item><title>${title.replace(/&/g, '&amp;')}</title><guid isPermaLink="true">${guid}</guid><link>https://x/${guid}</link><pubDate>${new Date(at).toUTCString()}</pubDate><enclosure url="u" length="1" type="application/x-nzb"/></item>`;
const feed = (items: string[]): string => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>x</title>${items.join('')}</channel></rss>`;

/** n filler listings, newest first, one a minute ending at `newest` */
const filler = (n: number, newest: number, tag = 'f'): string[] => Array.from({ length: n }, (_, i) => item(`Some.Other.Film.${tag}${i}.2025.1080p.WEB.h264-GRP`, newest - i * 60_000));

const cfg = { ...repostFeedConfigFromEnv({}), tickMs: 60_000 };
const clayface: WatchItem = { key: 'radarr:162', kind: 'movie', q: { kind: 'movie', title: 'Clayface', year: 2026 }, since: T0 - 3 * 3_600_000 };

function rig(pages: (url: string) => string | Error, o: { watched?: WatchItem[]; take?: () => boolean; indexers?: { id: number; name: string }[] } = {}) {
  let now = T0;
  const calls: string[] = [];
  const matched: { key: string; rows: FeedRow[] }[] = [];
  const f = new RepostFeed(cfg, {
    prowlarr: { url: 'http://prowlarr', apiKey: 'k' },
    fetchImpl: (async (u: string) => {
      calls.push(u);
      const b = pages(u);
      if (b instanceof Error) throw b;
      return new Response(b, { status: 200 });
    }) as unknown as typeof fetch,
    indexers: async () => o.indexers ?? [{ id: 24, name: 'NZBgeek' }],
    take: o.take,
    watched: () => o.watched ?? [clayface],
    onMatch: (w, rows) => matched.push({ key: w.key, rows }),
    now: () => now,
  });
  return { f, calls, matched, advance: (ms: number) => (now += ms) };
}

describe('repost feed', () => {
  it('parses newznab items and indexer errors', () => {
    const p = parseFeed(feed([item('Clayface.2026.2160p.iT.WEB-DL.DV.HDR10Plus.H.265-KyoGo', T0, 'abc&amp;1')]), 'NZBgeek');
    expect(p.rows).toEqual([{ title: 'Clayface.2026.2160p.iT.WEB-DL.DV.HDR10Plus.H.265-KyoGo', guid: 'abc&1', at: T0, indexer: 'NZBgeek' }]);
    const e = parseFeed('<?xml version="1.0"?><error code="429" description="Indexer is disabled till 12/14/2026 22:28:36 due to recent failures." />', 'UC');
    expect(e.rows).toEqual([]);
    expect(e.error).toMatch(/^429 Indexer is disabled/);
  });

  it('reads nothing while no title is watched', async () => {
    const r = rig(() => feed([]), { watched: [] });
    await r.f.tick();
    expect(r.calls).toEqual([]);
  });

  it('a new matching listing starts the search; old, wrong-year and TV listings do not', async () => {
    const r = rig(() =>
      feed([
        item('Clayface.2026.2160p.iT.WEB-DL.DDP5.1.Atmos.DV.HDR10Plus.H.265-KyoGo', T0 - 10 * 60_000),
        item('Clayface.1989.1080p.BluRay.x264-OLD', T0 - 11 * 60_000),
        item('Clayface.S01E01.2026.1080p.WEB.h264-GRP', T0 - 12 * 60_000),
        item('Clayface.2026.1080p.WEB.h264-EDITH', T0 - 5 * 3_600_000), // before the last search: already seen by it
        ...filler(20, T0 - 13 * 60_000),
      ]),
    );
    await r.f.tick();
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toContain('/24/api?');
    expect(r.calls[0]).toContain('cat=2000');
    expect(r.matched).toHaveLength(1);
    expect(r.matched[0].key).toBe('radarr:162');
    expect(r.matched[0].rows.map((x) => x.title)).toEqual(['Clayface.2026.2160p.iT.WEB-DL.DDP5.1.Atmos.DV.HDR10Plus.H.265-KyoGo']);
  });

  it('a listing seen once is not matched again on the next read', async () => {
    let items = [item('Clayface.2026.2160p.WEB-DL.DV.H.265-KyoGo', T0 - 60_000, 'k1'), ...filler(10, T0 - 2 * 60_000)];
    const r = rig(() => feed(items));
    await r.f.tick();
    expect(r.matched).toHaveLength(1);
    r.advance(31 * 60_000);
    items = [item('Unrelated.2024.1080p.WEB.h264-GRP', T0 + 30 * 60_000, 'n1'), ...items];
    await r.f.tick();
    expect(r.calls).toHaveLength(2);
    expect(r.matched).toHaveLength(1);
  });

  it('waits between reads: half of what one page covered, within 10-30 min', async () => {
    // 100 listings a minute apart = 99 min covered -> next read after 30 min (the max)
    const r = rig(() => feed(filler(100, T0)));
    await r.f.tick();
    r.advance(29 * 60_000);
    await r.f.tick();
    expect(r.calls).toHaveLength(1);
    r.advance(60_000);
    await r.f.tick();
    expect(r.calls).toHaveLength(2);
    // a busy feed (100 listings in 10 min) is read again after 10 min (the min); the second read pages until it reaches the first
    let base = T0;
    const busy = rig((u) => {
      const off = Number(new URL(u).searchParams.get('offset'));
      return feed(Array.from({ length: 100 }, (_, i) => item(`Busy.${off + i}.2025.1080p.WEB.h264-GRP`, base - (off + i) * 6_000, `b${base}-${off + i}`)));
    });
    await busy.f.tick();
    expect(busy.calls).toHaveLength(1);
    busy.advance(10 * 60_000);
    base = T0 + 90 * 60_000; // 300 newer listings since: more than a page
    await busy.f.tick();
    // three pages never reach the first read's listings, so it stops at REPOST_FEED_PAGES (3)
    expect(busy.calls).toHaveLength(4);
    expect(busy.calls.slice(1).map((u) => new URL(u).searchParams.get('offset'))).toEqual(['0', '100', '200']);
  });

  it('an indexer error is logged and retried after the longest gap; other indexers still read', async () => {
    const r = rig((u) => (u.includes('/25/') ? '<error code="429" description="Indexer is disabled" />' : feed([item('Clayface.2026.1080p.WEB.h264-EDITH', T0 - 60_000)])), {
      indexers: [{ id: 25, name: 'UC' }, { id: 24, name: 'NZBgeek' }],
    });
    await r.f.tick();
    expect(r.f.counters.errors).toBe(1);
    expect(r.matched).toHaveLength(1);
    r.advance(29 * 60_000);
    await r.f.tick();
    expect(r.calls.filter((u) => u.includes('/25/'))).toHaveLength(1);
  });

  it('an episode is watched on the TV feed, by series name and episode', async () => {
    const ep: WatchItem = { key: 'sonarr:9:2:1', kind: 'tv', q: { kind: 'tv', names: ['Fallout'], season: 2, episode: 1 }, since: T0 - 3_600_000 };
    const r = rig(() => feed([item('Fallout.S02E02.2160p.AMZN.WEB-DL.H.265-FLUX', T0 - 60_000), item('Fallout.S02E01.2160p.AMZN.WEB-DL.H.265-FLUX', T0 - 2 * 60_000), item('Fallout.S02.2160p.AMZN.WEB-DL.H.265-FLUX', T0 - 3 * 60_000)]), { watched: [ep] });
    await r.f.tick();
    expect(r.calls[0]).toContain('cat=5000');
    expect(r.matched.map((m) => m.rows.map((x) => x.title))).toEqual([['Fallout.S02E01.2160p.AMZN.WEB-DL.H.265-FLUX']]);
  });

  it('reads nothing when the budget says no', async () => {
    const r = rig(() => feed([item('Clayface.2026.1080p.WEB.h264-EDITH', T0 - 60_000)]), { take: () => false });
    await r.f.tick();
    expect(r.calls).toEqual([]);
    expect(r.f.counters.budget).toBe(1);
  });

  it('REPOST_FEED=off turns it off; knobs are bounded', () => {
    expect(repostFeedConfigFromEnv({ REPOST_FEED: 'off' }).enabled).toBe(false);
    const c = repostFeedConfigFromEnv({ REPOST_FEED_MIN_SEC: '5', REPOST_FEED_PAGES: '50' });
    expect(c.minGapMs).toBe(60_000);
    expect(c.pages).toBe(10);
  });
});
