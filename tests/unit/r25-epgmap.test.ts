import { describe, expect, it } from 'vitest';
import { mergeGuides, normName, xmltvTime } from '../../server/src/epgmap';

const NOW = Date.UTC(2026, 9, 27, 9, 0, 0);
const xml = `<tv>
<channel id="CNN.HD.us2"><display-name>CNN HD</display-name></channel>
<channel id="truTV.HD.(Pacific).us2"><display-name>truTV HD (Pacific)</display-name></channel>
<channel id="truTV.HD.us2"><display-name>truTV HD</display-name></channel>
<programme start="20261027090000 +0000" stop="20261027100000 +0000" channel="CNN.HD.us2"><title>Early Start</title></programme>
<programme start="20261027090000 +0000" stop="20261027100000 +0000" channel="truTV.HD.(Pacific).us2"><title>West show</title></programme>
<programme start="20261027090000 +0000" stop="20261027100000 +0000" channel="truTV.HD.us2"><title>East show</title></programme>
<programme start="20261101090000 +0000" stop="20261101100000 +0000" channel="CNN.HD.us2"><title>Too far</title></programme>
</tv>`;

describe('guide matching', () => {
  it('normalises names across feeds', () => {
    expect(normName('CNN')).toBe(normName('CNN.HD'));
    expect(normName('Fox News Channel')).toBe(normName('Fox News'));
    expect(xmltvTime('20261027090000 -0700')).toBe(Date.UTC(2026, 9, 27, 16, 0, 0));
  });
  it('re-keys programmes to our ids, prefers East, drops far-future ones', () => {
    const g = mergeGuides([xml], [{ id: 'CNN.us', name: 'CNN' }, { id: 'truTV.us', name: 'truTV' }, { id: 'X.us', name: 'Nothing' }], NOW);
    expect(g.matched).toBe(2);
    expect(g.xml).toContain('channel="CNN.us"');
    expect(g.xml).toContain('East show');
    expect(g.xml).not.toContain('West show');
    expect(g.xml).not.toContain('Too far');
  });
});

import { dropIncompleteTail } from '../../server/src/livehls';
describe('live tail', () => {
  const mk = (n: number, start: string) => ['#EXTM3U', '#EXT-X-TARGETDURATION:12', `#EXT-X-PROGRAM-DATE-TIME:${start}`, ...Array.from({ length: n }, (_, i) => `#EXTINF:12.000,\nseg${i}.ts`)].join('\n');
  it('hides a segment that is still being written, keeps complete ones', () => {
    const t0 = Date.parse('2026-10-27T09:00:00Z');
    const pl = mk(5, '2026-10-27T09:00:00Z'); // ends 09:01:00
    expect(dropIncompleteTail(pl, t0 + 55_000)).not.toContain('seg4.ts'); // last runs 09:00:48-09:01:00, now 09:00:55
    expect(dropIncompleteTail(pl, t0 + 55_000)).toContain('seg3.ts');
    expect(dropIncompleteTail(pl, t0 + 70_000)).toContain('seg4.ts');
    expect(dropIncompleteTail(mk(3, '2026-10-27T09:00:00Z'), t0 + 20_000)).toContain('seg2.ts');
  });
});

import { decodeUpstream, encodeUpstream } from '../../server/src/livehls';
describe('long upstream urls', () => {
  it('short urls stay base64, long ones become a short server-side id that decodes back', () => {
    const short = 'https://a.example/x/index.m3u8';
    expect(decodeUpstream(encodeUpstream(short))).toBe(short);
    const long = `https://cdn.example/seg.ts?token=${'x'.repeat(3000)}`;
    const id = encodeUpstream(long);
    expect(id.length).toBeLessThan(40);
    expect(decodeUpstream(id)).toBe(long);
    expect(decodeUpstream('~gone')).toBe('');
  });
});

import { indexTvLogos, logoScore } from '../../server/src/iptvorg';
describe('logo choice', () => {
  it('prefers a wide transparent wordmark over a square tile', () => {
    const wide = { channel: 'Y', url: 'a', width: 512, height: 193, format: 'PNG', tags: [] as string[] };
    const tile = { channel: 'Y', url: 'b', width: 376, height: 288, format: 'PNG', tags: [] as string[] };
    expect(logoScore(wide)).toBeGreaterThan(logoScore(tile));
    expect(logoScore({ ...tile, format: 'JPEG' })).toBeLessThan(logoScore(tile));
    expect(logoScore({ ...wide, format: 'SVG' })).toBeLessThan(logoScore(tile));
  });
  it('indexes tv-logos by normalised name', () => {
    const m = indexTvLogos(['countries/united-states/yahoo-finance-us.png', 'countries/united-kingdom/bbc-news-uk.png', 'misc/vod/x.png']);
    expect(m.get('yahoofinance')).toContain('yahoo-finance-us.png');
    expect(m.get('bbcnews')).toContain('bbc-news-uk.png');
  });
});

describe('guide artwork', () => {
  it('drops programme <icon>/<image> (Jellyfin would download each into its image cache) and keeps the rest', () => {
    const x = `<tv><channel id="a"><display-name>CNN</display-name></channel><programme start="20261027090000 +0000" stop="20261027100000 +0000" channel="a"><title>T</title><desc>D</desc><icon src="http://x/p.jpg"/><image type="poster">http://x/q.jpg</image><category>news</category></programme></tv>`;
    const g = mergeGuides([x], [{ id: 'CNN.us', name: 'CNN' }], NOW);
    expect(g.programmes).toBe(1);
    expect(g.xml).not.toMatch(/icon|image|http:\/\/x/);
    expect(g.xml).toContain('<title>T</title><desc>D</desc><category>news</category>');
  });
});
