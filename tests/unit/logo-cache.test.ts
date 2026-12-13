import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { IptvOrg } from '../../server/src/live/iptvorg';
import { ImageCache, resolveImage } from '../../server/src/images/images';
import { probeLogo } from '../../server/src/images/logopick';
import { contrastRatio, relLuminance } from '../../shared/logo';

const solid = (w: number, h: number, c: { r: number; g: number; b: number; alpha: number }) => sharp({ create: { width: w, height: h, channels: 4, background: c } }).png().toBuffer();
/** a mark of colour c in the middle of a transparent canvas */
async function mark(c: { r: number; g: number; b: number }, w = 200, h = 100) {
  const inner = await sharp({ create: { width: w / 2, height: h / 2, channels: 4, background: { ...c, alpha: 1 } } }).png().toBuffer();
  return sharp({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: inner, left: w / 4, top: h / 4 }]).png().toBuffer();
}
const lumHex = (h: string) => relLuminance(parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16));

describe('probeLogo (real decode through sharp)', () => {
  it.each([
    ['white', { r: 255, g: 255, b: 255 }, 'dark'],
    ['black', { r: 0, g: 0, b: 0 }, 'light'],
    ['CNN red', { r: 204, g: 0, b: 0 }, 'light'],
    ['navy', { r: 10, g: 42, b: 107 }, 'light'],
    ['yellow', { r: 255, g: 212, b: 0 }, 'dark'],
  ] as const)('%s on transparency: real size, contrast >= 3:1, expected tone', async (_n, c, tone) => {
    const m = await probeLogo(await mark(c), sharp);
    expect(m).not.toBeNull();
    expect([m!.logoW, m!.logoH]).toEqual([100, 50]);
    expect(m!.tone).toBe(tone);
    expect(m!.logoFill).toBe(1); // trimmed to its own box: a solid block fills all of it
    const l = relLuminance(c.r, c.g, c.b);
    expect(Math.min(contrastRatio(l, lumHex(m!.logoBg)), contrastRatio(l, lumHex(m!.logoBg2)))).toBeGreaterThanOrEqual(3);
  });
  it('a low-alpha white mark is still white (dark ground); undecodable bytes give null', async () => {
    const faint = await sharp({ create: { width: 100, height: 100, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0.4 } } }).png().toBuffer();
    expect((await probeLogo(faint, sharp))?.tone).toBe('dark');
    expect(await probeLogo(Buffer.from([1, 2, 3]), sharp)).toBeNull();
    // fully transparent: nothing to measure -> the neutral dark ground, real size kept
    const empty = await probeLogo(await solid(80, 40, { r: 0, g: 0, b: 0, alpha: 0 }), sharp);
    expect(empty).toMatchObject({ logoW: 80, logoH: 40, tone: 'dark' });
  });
});

function org(files: Record<string, () => Response>, data: Record<string, unknown>) {
  const f = (async (u: string) => {
    const n = /api\/(\w+)\.json/.exec(u)?.[1];
    if (n) return new Response(JSON.stringify(data[n]));
    if (u.startsWith('https://api.github.com/')) return new Response(JSON.stringify({ tree: [{ path: 'countries/united-states/cnn-us.png' }, { path: 'countries/united-states/small-us.png' }] }));
    const hit = Object.entries(files).find(([k]) => u === k);
    if (hit) return hit[1]();
    return new Response('#EXTM3U');
  }) as unknown as typeof fetch;
  return new IptvOrg({ enabled: true, countries: ['US'], languages: [], excludeCategories: [], maxChannels: 10, selfUrl: 'http://c:1', refreshHours: 24, epgUrls: [], extraPlaylists: [], pluto: false, probe: true }, mkdtempSync(join(tmpdir(), 'iptv-logo-cache-')), 'k', f);
}
const chans = (...n: string[]) => ({
  channels: n.map((x) => ({ id: `${x}.us`, name: x, country: 'US', categories: ['news'] })),
  streams: n.map((x) => ({ channel: `${x}.us`, url: `https://x/${x}.m3u8` })),
  feeds: [] as unknown[],
});
const idOf = (m3u: string, name: string) => new RegExp(`tvg-logo="http://c:1/iptv/logo/([0-9a-f]{16})\\?k=[^"]*"[^\\n]*,${name}\\n`).exec(m3u)?.[1];

describe('IptvOrg logo cache', () => {
  it('renders an SVG logo to a 1024-px PNG, measures it, and exposes size + ground by channel name', async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80" viewBox="0 0 200 80"><rect x="10" y="10" width="180" height="60" fill="#ffffff"/></svg>`;
    const o = org({ 'https://img/a.svg': () => new Response(svg, { headers: { 'content-type': 'image/svg+xml' } }) }, { ...chans('Alpha'), logos: [{ channel: 'Alpha.us', url: 'https://img/a.svg', width: 200, height: 80, format: 'SVG', tags: [], in_use: true }] });
    await o.refresh();
    const id = idOf(o.playlist(), 'Alpha')!;
    expect(id).toBeTruthy();
    const got = await o.logo(id);
    expect(got?.type).toBe('image/png');
    const meta = await sharp(got!.body).metadata();
    expect(meta.width).toBe(1024); // vector: rendered at full quality, not at its nominal 200 px
    expect(meta.height).toBe(410);
    const m = o.logoMetaFor('Alpha')!;
    expect([m.logoW, m.logoH]).toEqual([922, 308]);
    expect(m.logoBg).toMatch(/^#[0-9a-f]{6}$/);
    expect(lumHex(m.logoBg)).toBeLessThan(0.05); // white mark -> dark ground
    expect(o.logoMetaFor('Unknown')).toBeUndefined();
  });

  it('falls back to the best raster of the channel when the vector cannot be fetched or rendered', async () => {
    const png = await mark({ r: 204, g: 0, b: 0 }, 400, 200);
    const o = org(
      { 'https://img/b.svg': () => new Response('not svg', { headers: { 'content-type': 'image/svg+xml' } }), 'https://img/b.png': () => new Response(png, { headers: { 'content-type': 'image/png' } }) },
      { ...chans('Beta'), logos: [{ channel: 'Beta.us', url: 'https://img/b.svg', width: 100, height: 50, format: 'SVG', tags: [], in_use: true }, { channel: 'Beta.us', url: 'https://img/b.png', width: 400, height: 200, format: 'PNG', tags: [], in_use: true }] },
    );
    await o.refresh();
    const got = await o.logo(idOf(o.playlist(), 'Beta')!);
    expect(got?.type).toBe('image/png');
    expect(o.logoMetaFor('Beta')).toMatchObject({ logoW: 200, logoH: 100 });
  });

  it('tv-logos replaces a weak database pick but never a strong one (CNN keeps its 960-px logo)', async () => {
    const o = org({}, {
      ...chans('CNN', 'Small'),
      logos: [
        { channel: 'CNN.us', url: 'https://img/cnn.png', width: 960, height: 458, format: 'PNG', tags: [], in_use: true },
        { channel: 'Small.us', url: 'https://img/small.png', width: 120, height: 60, format: 'PNG', tags: [], in_use: true },
      ],
    });
    await o.refresh();
    const m3u = o.playlist();
    const srcs = (name: string) => idOf(m3u, name)!;
    // the cache index maps each published id back to the source it will fetch
    const index = JSON.parse((await import('node:fs')).readFileSync(join((o as unknown as { dir: string }).dir, 'logos.json'), 'utf8')) as Record<string, string>;
    expect(index[srcs('CNN')]).toBe('https://img/cnn.png');
    expect(index[srcs('Small')]).toContain('raw.githubusercontent.com/tv-logo/tv-logos');
  });
});

describe('image proxy: channel logos', () => {
  const cfg = { tmdbImageBase: 'https://t', jellyfinUrl: 'http://jf:8096', cacheDir: join(mkdtempSync(join(tmpdir(), 'imgcache-')), 'c'), imageCacheMaxMb: 64 };
  const ID = '0123456789abcdef0123456789abcdef';

  it('jfl: is fetched without Jellyfin resizing (no maxWidth, no quality), tag kept', () => {
    const r = resolveImage(`jfl:${ID}:abc123`, cfg, 480)!;
    expect(r.logo).toBe(true);
    expect(r.url).toBe(`http://jf:8096/Items/${ID}/Images/Primary?tag=abc123`);
    expect(resolveImage('jfl:../../etc:abc', cfg)).toBeNull();
  });

  it('serves lossless with alpha, brings a small mark up to 256 px (lanczos3), and downsizes a big one sharply', async () => {
    const src = await mark({ r: 204, g: 0, b: 0 }, 400, 200);
    const fetchImpl = (async () => new Response(src, { headers: { 'content-type': 'image/png' } })) as unknown as typeof fetch;
    const ic = new ImageCache(cfg as never, fetchImpl);
    // a 400-px canvas whose mark is 200x100: trimmed, then brought to 256 px on the long side (never blurrier than needed), lossless WebP
    const up = await ic.get(`jfl:${ID}:t1`, { w: 960, format: 'webp', webpOk: true });
    if ('failed' in up) throw new Error(up.failed);
    expect(up.contentType).toBe('image/webp');
    const m1 = await sharp(up.body).metadata();
    expect([m1.width, m1.height]).toEqual([256, 128]);
    const px = await sharp(up.body).ensureAlpha().raw().toBuffer();
    // the transparent margin is trimmed so the mark is centred; the remaining mark is opaque
    expect(px[3]).toBe(255);
    const mid = (64 * 256 + 128) * 4;
    expect([px[mid], px[mid + 1], px[mid + 2], px[mid + 3]]).toEqual([204, 0, 0, 255]); // exact colour: lossless
    // no WebP in Accept: PNG, and AVIF is never used for a logo
    const p = await ic.get(`jfl:${ID}:t1`, { w: 150, format: 'orig', webpOk: false });
    if ('failed' in p) throw new Error(p.failed);
    expect(p.contentType).toBe('image/png');
    expect((await sharp(p.body).metadata()).width).toBe(256); // upscaled instead of the requested 150: a small mark is never served small
    // a big logo (800x400 mark) is only ever downsized
    const bigSrc = await mark({ r: 204, g: 0, b: 0 }, 1600, 800);
    const ic2 = new ImageCache(cfg as never, (async () => new Response(bigSrc, { headers: { 'content-type': 'image/png' } })) as unknown as typeof fetch);
    const big = await ic2.get(`jfl:${ID}:t2`, { w: 150, format: 'orig', webpOk: false });
    if ('failed' in big) throw new Error(big.failed);
    expect((await sharp(big.body).metadata()).width).toBe(160); // widths snap to the proxy buckets (150 -> 160)
    const av = await ic.get(`jfl:${ID}:t1`, { w: 240, format: 'avif', webpOk: true });
    if ('failed' in av) throw new Error(av.failed);
    expect(av.contentType).toBe('image/webp');
  });
});

describe('channel logo URL', () => {
  it('carries a version so browsers and CDNs drop pre-trim copies served as immutable', async () => {
    const { jfChannelLogo } = await import('../../server/src/catalog/map');
    const r = jfChannelLogo('0123456789abcdef0123456789abcdef', 'abc123');
    expect(r && r.kind === 'url' && r.url).toMatch(/&lv=4$/);
    expect(jfChannelLogo(undefined, 'x')).toBeUndefined();
  });
});

describe('channel logo URL signing', () => {
  it('still gets its signature and blurhash with the version parameter present', async () => {
    const { signImageUrls, Signer } = await import('../../server/src/security/security');
    const { annotateBlurhash } = await import('../../server/src/images/images');
    const { jfChannelLogo } = await import('../../server/src/catalog/map');
    const ref = jfChannelLogo('0123456789abcdef0123456789abcdef', 'abc123')!;
    const json = JSON.stringify({ logo: ref });
    const signed = signImageUrls(json, new Signer(Buffer.from('k'.repeat(32))));
    expect(signed).toMatch(/&lv=4&sig=[A-Za-z0-9_-]+"/);
    const out = annotateBlurhash(signed, () => 'LEHV6nWB2yk8pyo0adR*.7kCMdnj');
    expect(out).toContain('"blurhash"');
  });
});
