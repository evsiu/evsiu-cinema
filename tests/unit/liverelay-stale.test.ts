import { describe, expect, it } from 'vitest';
import { expectedLength, isPlaylistResponse, looksLikePlaylist, mediaContentType } from '../../server/src/live/livehls';

describe('live relay playlist sanity', () => {
  it('an empty or non-playlist body is not a playlist (so the relay serves its last good one)', () => {
    expect(looksLikePlaylist('application/vnd.apple.mpegurl', '')).toBe(false);
    expect(looksLikePlaylist('text/html', '<html></html>')).toBe(false);
    expect(looksLikePlaylist('application/vnd.apple.mpegurl', '#EXTM3U\n#EXT-X-TARGETDURATION:13\n')).toBe(true);
  });
  it('the file name decides what a media answer is: a key or segment labelled mpegurl is not a playlist; a name that says nothing goes by the type', () => {
    expect(isPlaylistResponse('/live/v1/prd/Crunchyroll/ts_aes/1796740867.key', 'application/vnd.apple.mpegurl')).toBe(false);
    expect(isPlaylistResponse('/a/seg12.ts', 'application/x-mpegURL')).toBe(false);
    expect(isPlaylistResponse('/a/index.m3u8', 'text/plain')).toBe(true);
    expect(isPlaylistResponse('/playlist', 'application/vnd.apple.mpegurl')).toBe(true);
    expect(isPlaylistResponse('/a/seg12.ts', 'video/mp2t')).toBe(false);
    expect(mediaContentType('/x/1.key', 'application/vnd.apple.mpegurl')).toBe('application/octet-stream');
    expect(mediaContentType('/x/1.ts', 'application/vnd.apple.mpegurl')).toBe('video/mp2t');
    expect(mediaContentType('/x/1.ts', 'video/mp2t')).toBe('video/mp2t');
  });
  it('a gzip body has no checkable length (fetch decodes it; content-length is the encoded size)', () => {
    expect(expectedLength(new Headers({ 'content-length': '36', 'content-encoding': 'gzip' }))).toBe(0);
    expect(expectedLength(new Headers({ 'content-length': '36' }))).toBe(36);
  });
});
