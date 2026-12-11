// Round 18: the player says why a stream failed; genre / browse pages stop listing unreleased and unrated titles; the
// Marvel and DC brand pages stop sharing a generic superhero row.
import { describe, expect, it } from 'vitest';
import { diagnoseStream, hintForStatus } from '../../web/src/player/diagnose';
import { BROWSE_FLOOR, discoverParams } from '../../shared/search/discover';
import { BRANDS } from '../../shared/catalog/brands';

const reply = (status: number, body = '') => ({ status, ok: status < 400, text: async () => body });

describe('diagnoseStream', () => {
  it('403 on the stream = blocked through the Cloudflare tunnel', async () => {
    const why = await diagnoseStream('/api/stream/tok/Videos/1/stream', 'direct', async () => reply(403));
    expect(why).toMatch(/Cloudflare/);
    expect(why).toMatch(/Tailscale/);
  });
  it('401 = expired link, 404 = gone, 5xx = Jellyfin', () => {
    expect(hintForStatus(401)).toMatch(/expired/);
    expect(hintForStatus(404)).toMatch(/no longer/);
    expect(hintForStatus(502)).toMatch(/Jellyfin/);
    expect(hintForStatus(200)).toBeNull();
    expect(hintForStatus(206)).toBeNull();
  });
  it('a stream that answers fine = the device cannot play the format', async () => {
    const why = await diagnoseStream('/api/stream/tok/Videos/1/stream', 'direct', async () => reply(206));
    expect(why).toMatch(/could not play it/);
  });
  it('HLS: follows master → media playlist → first segment and reports the first bad answer', async () => {
    const seen: string[] = [];
    const f = async (u: string) => {
      seen.push(new URL(u, 'http://localhost/').pathname);
      if (u.endsWith('master.m3u8')) return reply(200, '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmain.m3u8\n');
      if (u.endsWith('main.m3u8')) return reply(200, '#EXTM3U\n#EXTINF:6,\nseg0.ts\n');
      return reply(500);
    };
    const why = await diagnoseStream('/api/stream/tok/Videos/1/master.m3u8', 'hls', f);
    expect(seen).toEqual(['/api/stream/tok/Videos/1/master.m3u8', '/api/stream/tok/Videos/1/main.m3u8', '/api/stream/tok/Videos/1/seg0.ts']);
    expect(why).toMatch(/Jellyfin/);
  });
  it('an empty playlist = the transcoder produced nothing', async () => {
    const why = await diagnoseStream('/x/master.m3u8', 'hls', async () => reply(200, '#EXTM3U\n'));
    expect(why).toMatch(/empty playlist/);
  });
  it('a network failure = cannot reach the NAS at all, and never throws', async () => {
    const why = await diagnoseStream('/x', 'direct', async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(why).toMatch(/could not reach the server/);
  });
});

describe('genre / browse discover params', () => {
  const today = '2026-10-26';
  it('never ask TMDB for titles released after today', () => {
    expect(discoverParams('movie', { genre: 'action' }, today).primaryReleaseDateLte).toBe(today);
    expect(discoverParams('show', { genre: 'comedy' }, today).firstAirDateLte).toBe(today);
    expect(discoverParams('movie', { sort: 'newest' }, today).primaryReleaseDateLte).toBe(today);
    // a future decade is capped, an earlier explicit end is kept
    expect(discoverParams('movie', { decade: 2020 }, today).primaryReleaseDateLte).toBe(today);
    expect(discoverParams('movie', { decade: 1990 }, today).primaryReleaseDateLte).toBe('1999-12-31');
  });
  it('always carries a vote-count floor so unrated titles stay out', () => {
    expect(discoverParams('movie', { genre: 'action' }, today).voteCountGte).toBe(BROWSE_FLOOR.movie);
    expect(discoverParams('show', { genre: 'action' }, today).voteCountGte).toBe(BROWSE_FLOOR.tv);
    expect(discoverParams('movie', { sort: 'newest' }, today).voteCountGte).toBe(BROWSE_FLOOR.newest);
    expect(Number(discoverParams('movie', { minScore: 7 }, today).voteCountGte)).toBeGreaterThanOrEqual(50);
    expect(Number(discoverParams('movie', { sort: 'score' }, today).voteCountGte)).toBeGreaterThanOrEqual(200);
  });
});

describe('brand pages', () => {
  it('Marvel and DC pages do not share a generic superhero row', () => {
    for (const id of ['marvel', 'dc']) expect(BRANDS.find((b) => b.id === id)?.collections).not.toContain('superhero');
    expect(BRANDS.find((b) => b.id === 'marvel')?.collections).toEqual(['mcu', 'marvel-studios']);
    expect(BRANDS.find((b) => b.id === 'dc')?.collections).toEqual(['dc', 'dc-tv']);
  });
});
