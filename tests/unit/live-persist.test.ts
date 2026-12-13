import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IptvOrg } from '../../server/src/live/iptvorg';

const cfg = { enabled: true, countries: ['US'], languages: [], excludeCategories: [], maxChannels: 10, selfUrl: 'http://c:1', refreshHours: 24, epgUrls: [], extraPlaylists: [], pluto: false, probe: true };

describe('IptvOrg: what the relay learns survives a restart', () => {
  it('the winning stream per channel is written and read back by a new instance', () => {
    const dir = mkdtempSync(join(tmpdir(), 'iptv-learn-'));
    const a = new IptvOrg(cfg, dir, 'k', (async () => new Response('')) as typeof fetch);
    a.history.noteWin('CNN', 'https://o/cnn.m3u8', 900);
    a.history.noteFail('https://dead/x.m3u8');
    a.saveLearned();
    const b = new IptvOrg(cfg, dir, 'k', (async () => new Response('')) as typeof fetch);
    expect(b.history.winner('cnn')).toMatchObject({ url: 'https://o/cnn.m3u8', ms: 900 });
    expect(b.history.failedRecently('https://dead/x.m3u8')).toBe(true);
  });

  it('a codec check on a slow origin no longer holds the tune-in: past the budget the stream is taken as H.264, the check goes on and is remembered', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'iptv-avc-'));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const f = (async (u: string) => {
      if (u.includes('/slow/')) { await gate; return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="hvc1.1.6.L93"\nx.m3u8\n'); }
      return new Response('#EXTM3U');
    }) as unknown as typeof fetch;
    const org = new IptvOrg(cfg, dir, 'k', f);
    (org as unknown as { m3u: string }).m3u = '#EXTM3U\n#EXTINF:-1 tvg-id="a" tvg-name="Slow" group-title="News",Slow\nhttps://o/slow/m.m3u8\n';
    const t0 = Date.now();
    expect(await org.avcUrlFor('Slow', 100)).toBe('https://o/slow/m.m3u8');
    expect(Date.now() - t0).toBeLessThan(1000);
    release();
    await new Promise((r) => setTimeout(r, 30));
    // the finished check is cached: this stream is HEVC-only, so a second ask skips it
    expect(await org.isHevc('https://o/slow/m.m3u8')).toBe(true);
    expect(await org.avcUrlFor('Slow', 100)).toBeUndefined();
  });

  it('the codec check and the relay share ONE master-playlist fetch (a master only; a media playlist is always read fresh)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'iptv-share-'));
    const hits: string[] = [];
    const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="avc1.64001f"\nx.m3u8\n';
    const f = (async (u: string) => { hits.push(u); return new Response(u.includes('/media/') ? '#EXTM3U\n#EXTINF:6,\ns1.ts\n' : MASTER); }) as unknown as typeof fetch;
    const org = new IptvOrg(cfg, dir, 'k', f);
    expect(org.sharedMaster('https://o/m/master.m3u8')).toBeUndefined();
    const check = org.isHevc('https://o/m/master.m3u8');
    // while the check is in flight, the relay can already join it
    const joined = org.sharedMaster('https://o/m/master.m3u8');
    expect(joined).toBeDefined();
    expect(await check).toBe(false);
    expect((await joined)?.text).toContain('#EXT-X-STREAM-INF');
    expect(org.sharedMaster('https://o/m/master.m3u8')).toBeDefined(); // still shared right after
    expect(hits).toEqual(['https://o/m/master.m3u8']);
    await org.isHevc('https://o/media/index.m3u8');
    await new Promise((r) => setTimeout(r, 10));
    expect(org.sharedMaster('https://o/media/index.m3u8')).toBeUndefined();
  });

  it('a stream a real play proved alive is not probed again by the next sweep', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'iptv-skip-'));
    const probed: string[] = [];
    const data: Record<string, unknown> = {
      channels: [{ id: 'A.us', name: 'A', country: 'US', categories: ['news'] }],
      streams: [{ channel: 'A.us', url: 'https://ok/a.m3u8', quality: '720p' }],
      feeds: [], logos: [],
    };
    const f = (async (u: string) => {
      const n = /\/(channels|streams|feeds|logos)\.json/.exec(u)?.[1];
      if (n) return new Response(JSON.stringify(data[n]));
      if (u.includes('github.com')) return new Response(JSON.stringify({ tree: [] }));
      probed.push(u);
      return new Response('#EXTM3U\n#EXTINF:4,\nseg.ts\n');
    }) as unknown as typeof fetch;
    const org = new IptvOrg(cfg, dir, 'k', f);
    org.noteHealthy('https://ok/a.m3u8');
    await org.refresh();
    expect(probed.filter((u) => u === 'https://ok/a.m3u8')).toEqual([]);
    expect(org.playlist()).toContain('https://ok/a.m3u8');
  });
});
