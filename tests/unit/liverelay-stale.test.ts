import { describe, expect, it } from 'vitest';
import { looksLikePlaylist } from '../../server/src/live/livehls';

describe('live relay playlist sanity', () => {
  it('an empty or non-playlist body is not a playlist (so the relay serves its last good one)', () => {
    expect(looksLikePlaylist('application/vnd.apple.mpegurl', '')).toBe(false);
    expect(looksLikePlaylist('text/html', '<html></html>')).toBe(false);
    expect(looksLikePlaylist('application/vnd.apple.mpegurl', '#EXTM3U\n#EXT-X-TARGETDURATION:13\n')).toBe(true);
  });
});
