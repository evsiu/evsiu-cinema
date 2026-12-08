import { describe, expect, it } from 'vitest';
import { bestRaster, logoIsWeak, logoUsable, MIN_SHORT_SIDE, pickBestLogo, rankLogos, type LogoCandidate } from '../../server/src/images/logopick';
import { selectChannels } from '../../server/src/live/iptvorg';

const png = (url: string, width: number, height: number, extra: Partial<LogoCandidate> = {}): LogoCandidate => ({ url, width, height, format: 'PNG', tags: [], in_use: true, ...extra });

describe('pickBestLogo', () => {
  it('picks the 960-px logo for CNN (real iptv-org rows), not the 376-px one', () => {
    const rows = [
      png('https://jiotvimages.cdn.jio.com/dare_images/images/CNN.png', 376, 288),
      png('https://upload.wikimedia.org/wikipedia/commons/thumb/b/b1/CNN.svg/960px-CNN.svg.png', 960, 458),
    ];
    expect(pickBestLogo(rows)?.width).toBe(960);
  });

  it('a big plain PNG beats a tiny "transparent horizontal" one (the old score gave size at most +10 of ~100)', () => {
    const tiny = png('https://x/tiny.png', 110, 40, { tags: ['transparent', 'horizontal'] });
    const big = png('https://x/big.png', 1800, 900);
    expect(pickBestLogo([tiny, big])).toBe(big);
  });

  it('vector beats every raster, however large', () => {
    const svg = { url: 'https://x/a.svg', format: 'SVG', width: 200, height: 100 };
    expect(pickBestLogo([png('https://x/huge.png', 4000, 2000), svg])).toBe(svg);
    // recognised by extension too when the format field is missing
    const bare = { url: 'https://x/b.svg?v=2' };
    expect(pickBestLogo([png('https://x/huge.png', 4000, 2000), bare])).toBe(bare);
  });

  it('PNG / WebP / transparent beat JPEG at similar size; a JPEG only wins when much bigger', () => {
    const jpg = png('https://x/a.jpg', 600, 300, { format: 'JPEG' });
    const p = png('https://x/a.png', 600, 300);
    expect(pickBestLogo([jpg, p])).toBe(p);
    expect(pickBestLogo([jpg, png('https://x/w.webp', 600, 300, { format: 'WEBP' })])?.format).toBe('WEBP');
    expect(pickBestLogo([png('https://x/o.png', 600, 300), png('https://x/t.png', 600, 300, { tags: ['transparent'] })])?.url).toBe('https://x/t.png');
    expect(pickBestLogo([png('https://x/small.png', 300, 150), png('https://x/big.jpg', 1600, 800, { format: 'JPEG' })])?.url).toBe('https://x/big.jpg');
  });

  it('ignores rasters under the short-side threshold, absurd aspect ratios and hosts that are never fetched', () => {
    expect(MIN_SHORT_SIDE).toBeGreaterThan(0);
    expect(logoUsable(png('https://x/s.png', 200, MIN_SHORT_SIDE - 1))).toBe(false);
    expect(logoUsable(png('https://x/s.png', 200, MIN_SHORT_SIDE))).toBe(true);
    expect(logoUsable(png('https://x/banner.png', 2400, 100))).toBe(false); // 24:1
    expect(logoUsable(png('https://x/sliver.png', 60, 400))).toBe(false);
    expect(logoUsable(png('ftp://x/a.png', 500, 500))).toBe(false);
    expect(logoUsable(png('http://localhost/a.png', 500, 500))).toBe(false);
    expect(logoUsable(png('http://192.168.1.2/a.png', 500, 500))).toBe(false);
    expect(logoUsable(png('http://10.0.0.5/a.png', 500, 500))).toBe(false);
    expect(logoUsable({ url: '' })).toBe(false);
    // a vector scales: a small nominal size is fine
    expect(logoUsable({ url: 'https://x/a.svg', format: 'SVG', width: 20, height: 20 })).toBe(true);
    expect(pickBestLogo([png('https://x/s.png', 500, 20), png('http://localhost/a.png', 900, 900)])).toBeUndefined();
    expect(pickBestLogo([])).toBeUndefined();
  });

  it('demotes a logo iptv-org no longer uses, and keeps a stated size above an unknown one', () => {
    const stale = png('https://x/stale.png', 800, 400, { in_use: false });
    const live = png('https://x/live.png', 500, 250);
    expect(pickBestLogo([stale, live])).toBe(live);
    const unknown: LogoCandidate = { url: 'https://x/unknown.png' };
    expect(pickBestLogo([unknown, png('https://x/known.png', 300, 150)])?.url).toBe('https://x/known.png');
    expect(pickBestLogo([unknown])).toBe(unknown); // usable when it is all there is
  });

  it('is stable: equal candidates keep iptv-org order, and the input is not mutated', () => {
    const a = png('https://x/a.png', 400, 200);
    const b = png('https://x/b.png', 400, 200);
    const input = [a, b];
    expect(rankLogos(input)).toEqual([a, b]);
    expect(input).toEqual([a, b]);
  });

  it('bestRaster / logoIsWeak', () => {
    const svg = { url: 'https://x/a.svg', format: 'SVG' };
    const r = png('https://x/r.png', 700, 300);
    expect(bestRaster([svg, r])).toBe(r);
    expect(logoIsWeak(undefined)).toBe(true);
    expect(logoIsWeak(svg)).toBe(false);
    expect(logoIsWeak(r)).toBe(false); // 210k px: as good as a curated 512 x 240 PNG
    expect(logoIsWeak(png('https://x/s.png', 200, 100))).toBe(true);
    expect(logoIsWeak(png('https://x/j.jpg', 2000, 1000, { format: 'JPEG' }))).toBe(true);
    expect(logoIsWeak({ url: 'https://x/u.png' })).toBe(true);
  });
});

describe('selectChannels uses it', () => {
  it('publishes the best logo, with the best raster as stand-in when the pick is a vector', () => {
    const out = selectChannels(
      [{ id: 'CNN.us', name: 'CNN', country: 'US', categories: ['news'] }],
      [{ channel: 'CNN.us', url: 'https://x/cnn.m3u8' }],
      [],
      [
        { channel: 'CNN.us', url: 'https://img/cnn-small.png', width: 376, height: 288, format: 'PNG', tags: [] },
        { channel: 'CNN.us', url: 'https://img/cnn.svg', width: 512, height: 244, format: 'SVG', tags: [] },
        { channel: 'CNN.us', url: 'https://img/cnn-big.png', width: 960, height: 458, format: 'PNG', tags: [] },
      ],
      { countries: ['US'], languages: [], excludeCategories: [], maxChannels: 10 },
    );
    expect(out[0]!.logo).toBe('https://img/cnn.svg');
    expect(out[0]!.logoAlt).toBe('https://img/cnn-big.png');
    expect(out[0]!.logoWeak).toBe(false);
  });
});
