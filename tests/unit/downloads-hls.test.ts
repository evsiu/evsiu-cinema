import { describe, expect, it } from 'vitest';
import { contentTypeFor, firstVariantOnly, nameAllocator, rewritePlaylist } from '../../web/src/downloads/hlsrewrite';

describe('offline HLS rewrite', () => {
  it('flattens a master + media playlist to local names', () => {
    const n = nameAllocator();
    const master = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="audio/a.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=3000000\nmain.m3u8?x=1\n';
    const out = rewritePlaylist(firstVariantOnly(master), 'https://nas/Videos/1/master.m3u8', n.alloc);
    expect(out).toContain('URI="r0.m3u8"');
    expect(out).toContain('\nr1.m3u8');
    expect(n.refs.map((r) => r.url)).toEqual(['https://nas/Videos/1/audio/a.m3u8', 'https://nas/Videos/1/main.m3u8?x=1']);
    const media = '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:6,\nseg0.m4s\n#EXTINF:6,\nseg1.m4s\n#EXT-X-ENDLIST';
    const m = rewritePlaylist(media, 'https://nas/Videos/1/main.m3u8', n.alloc);
    expect(m).toContain('URI="r2.mp4"');
    expect(m).toContain('\nr3.m4s\n');
    expect(m).toContain('\nr4.m4s\n');
    expect(n.refs[2].playlist).toBe(false);
  });
  it('reuses the name of a URL it has seen', () => {
    const n = nameAllocator();
    expect(n.alloc('https://a/x.ts', false)).toBe(n.alloc('https://a/x.ts', false));
  });
  it('keeps only the first variant of a ladder', () => {
    const m = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\na.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2\nb.m3u8\n';
    expect(firstVariantOnly(m)).not.toContain('b.m3u8');
  });
  it('content types', () => {
    expect(contentTypeFor('r1.m3u8')).toBe('application/vnd.apple.mpegurl');
    expect(contentTypeFor('r1.m4s')).toBe('video/iso.segment');
  });
});
