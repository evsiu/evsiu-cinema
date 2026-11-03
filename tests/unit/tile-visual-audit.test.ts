import { describe, expect, it } from 'vitest';
import { auditImageResponse, auditPreviewState, auditProbe, auditProbes, imageRefs, procPictures, type TileProbe } from '../../shared/catalog/tile-visual-audit';
import { previewPolicy, type PreviewEnv } from '../../shared/live/previewDevice';

const tile = (o: Partial<TileProbe> = {}): TileProbe => ({ page: 'home', rail: 0, index: 0, label: 'Dune', kind: 'img', loaded: true, naturalWidth: 342, w: 180, h: 270, src: '/api/img?x', ...o });

describe('tile picture probes', () => {
  it('a loaded picture, generated art and a text tile are fine', () => {
    expect(auditProbe(tile())).toEqual([]);
    expect(auditProbe(tile({ kind: 'data', naturalWidth: 0 }))).toEqual([]);
    expect(auditProbe(tile({ kind: 'text' }))).toEqual([]);
  });
  it('flags blank, missing, stuck, broken and collapsed pictures', () => {
    expect(auditProbe(tile({ kind: 'empty' }))[0]).toMatch(/blank/);
    expect(auditProbe(tile({ kind: 'none' }))[0]).toMatch(/no picture element/);
    expect(auditProbe(tile({ loaded: false }))[0]).toMatch(/never finished loading/);
    expect(auditProbe(tile({ naturalWidth: 0 }))[0]).toMatch(/broken image/);
    expect(auditProbe(tile({ w: 0, h: 0 }))[0]).toMatch(/collapsed/);
  });
  it('placeholder art is an issue only when asked for', () => {
    expect(auditProbe(tile({ kind: 'data' }), { strictPlaceholders: true })[0]).toMatch(/placeholder/);
  });
  it('auditProbes keeps the tile identity of each finding', () => {
    const f = auditProbes([tile(), tile({ rail: 2, index: 5, label: 'X', kind: 'empty' })]);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ rail: 2, index: 5, label: 'X' });
  });
});

const env = (o: Partial<PreviewEnv> = {}): PreviewEnv => ({ ua: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130 Safari/537.36', tvLayout: false, narrow: false, touch: false, mse: true, managedMse: false, nativeHls: false, deviceMemory: 8, cores: 8, ...o });

describe('preview state against previewPolicy', () => {
  it('desktop: up to 4 playing is fine, 5 is over budget', () => {
    const p = previewPolicy(env());
    expect(p.mode).toBe('stream');
    expect(auditPreviewState({ stripMode: 'stream', stripEngine: 'hlsjs', stripDevice: 'desktop', playing: p.max }, p)).toEqual([]);
    expect(auditPreviewState({ playing: p.max + 1 }, p)[0]).toMatch(/budget/);
  });
  it('a TV gets one, a phone two', () => {
    expect(previewPolicy(env({ tvLayout: true })).max).toBe(1);
    expect(previewPolicy(env({ narrow: true })).max).toBeLessThanOrEqual(2);
  });
  it('still policies allow no playing video and must be mirrored by the strip', () => {
    const p = previewPolicy(env({ reducedMotion: true }));
    expect(p.mode).toBe('still');
    expect(auditPreviewState({ stripMode: 'still:reduced-motion', stripEngine: 'hlsjs', stripDevice: 'desktop', playing: 0 }, p)).toEqual([]);
    expect(auditPreviewState({ playing: 1 }, p)[0]).toMatch(/policy is still/);
    expect(auditPreviewState({ stripMode: 'stream', playing: 0 }, p)[0]).toMatch(/strip says/);
  });
  it('no engine = still:no-playback-engine; Data Saver and autoplay-off likewise', () => {
    expect(previewPolicy(env({ mse: false })).reason).toBe('no-playback-engine');
    expect(previewPolicy(env({ saveData: true })).reason).toBe('save-data');
    expect(previewPolicy(env({ autoplayOff: true })).reason).toBe('autoplay-off');
  });
  it('a mismatched engine or device on the strip is reported', () => {
    const p = previewPolicy(env());
    expect(auditPreviewState({ stripEngine: 'native', playing: 0 }, p)[0]).toMatch(/engine/);
    expect(auditPreviewState({ stripDevice: 'iphone', playing: 0 }, p)[0]).toMatch(/device/);
  });
});

describe('API payload side', () => {
  const payload = { rows: [{ items: [{ title: { poster: { kind: 'url', url: '/api/img?src=a&sig=1' }, backdrop: { kind: 'url', url: '/api/img?src=b&sig=1' } } }, { title: { poster: { kind: 'proc', seed: 'x' } } }] }], channels: [{ logo: { kind: 'url', url: '/iptv/logo/1' } }] };
  it('finds every proxied picture with its path and ignores other urls', () => {
    const r = imageRefs(payload);
    expect(r.map((x) => x.url)).toEqual(['/api/img?src=a&sig=1', '/api/img?src=b&sig=1']);
    expect(r[0]!.path).toBe('$.rows[0].items[0].title.poster');
  });
  it('finds placeholder posters', () => {
    expect(procPictures(payload)).toEqual(['$.rows[0].items[1].title.poster']);
  });
  it('judges the proxy answer', () => {
    expect(auditImageResponse(200, 'image/webp', 5000)).toBeNull();
    expect(auditImageResponse(404, 'image/webp', 5000)).toMatch(/404/);
    expect(auditImageResponse(200, 'text/html', 5000)).toMatch(/not an image/);
    expect(auditImageResponse(200, 'image/jpeg', 10)).toMatch(/bytes/);
    expect(auditImageResponse(200, null, 5000)).toMatch(/missing/);
  });
  it('survives cycles-free deep and non-object input', () => {
    expect(imageRefs(null)).toEqual([]);
    expect(imageRefs('x')).toEqual([]);
    expect(procPictures(undefined)).toEqual([]);
  });
});
