import { describe, expect, it } from 'vitest';
import { outsideViaVpn } from '../../server/src/live/egress';
import { fetchText, viaProwlarr } from '../../server/src/usenet/nzb-source';

const P = { url: 'http://192.168.1.20:9696', apiKey: 'PK' };

describe('viaProwlarr', () => {
  it("sends the arr's container-name Prowlarr link to the configured Prowlarr", () => {
    expect(viaProwlarr('http://prowlarr:9696/24/download?apikey=x&link=abc&file=Film', P)).toBe('http://192.168.1.20:9696/24/download?apikey=x&link=abc&file=Film');
    expect(viaProwlarr('http://prowlarr:9696/24/api?t=get&id=1', { url: 'http://h:9696/prowlarr/' })).toBe('http://h:9696/prowlarr/24/api?t=get&id=1');
  });
  it('leaves other links alone', () => {
    expect(viaProwlarr('https://api.nzbgeek.info/api?t=get&id=1', P)).toBe('https://api.nzbgeek.info/api?t=get&id=1');
    expect(viaProwlarr('http://other:8080/24/download', P)).toBe('http://other:8080/24/download');
    expect(viaProwlarr('http://prowlarr:9696/settings', P)).toBe('http://prowlarr:9696/settings');
    expect(viaProwlarr('http://192.168.1.20:9696/24/download', P)).toBe('http://192.168.1.20:9696/24/download');
    expect(viaProwlarr('not a url', P)).toBe('not a url');
    expect(viaProwlarr('http://prowlarr:9696/24/download', undefined)).toBe('http://prowlarr:9696/24/download');
  });
  it('fetchText uses the rewritten URL and gives the key only to Prowlarr', async () => {
    const seen: { url: string; key?: string }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      seen.push({ url: String(url), key: (init?.headers as Record<string, string>)['X-Api-Key'] });
      return new Response('<nzb/>', { status: 200 });
    }) as unknown as typeof fetch;
    expect(await fetchText({ fetchImpl, prowlarr: P }, 'http://prowlarr:9696/24/download?link=a')).toBe('<nzb/>');
    expect(seen).toEqual([{ url: 'http://192.168.1.20:9696/24/download?link=a', key: 'PK' }]);
  });
});

describe('outsideViaVpn: the indexer never sees the home address', () => {
  const make = (vpnUp = true) => {
    const seen: string[] = [];
    const answer = (by: string) => (async (url: string, init?: RequestInit) => {
      seen.push(`${by} ${new URL(String(url)).host}${(init?.headers as Record<string, string> | undefined)?.['X-Api-Key'] ? ' +key' : ''}`);
      if (by === 'vpn' && !vpnUp) throw new Error('fetch failed');
      // (Prowlarr sends whoever asks for the file on to the indexer)
      return String(url).includes(':9696') ? new Response(null, { status: 301, headers: { location: 'https://api.nzbgeek.info/api?t=get&id=1' } }) : new Response('<nzb/>');
    }) as unknown as typeof fetch;
    return { seen, direct: answer('direct'), vpn: answer('vpn') };
  };
  it("asks Prowlarr directly and follows its redirect to the indexer through the VPN, without Prowlarr's key", async () => {
    const { seen, direct, vpn } = make();
    expect(await fetchText({ fetchImpl: outsideViaVpn(vpn, direct), prowlarr: P }, 'http://prowlarr:9696/24/download?link=a')).toBe('<nzb/>');
    expect(seen).toEqual(['direct 192.168.1.20:9696 +key', 'vpn api.nzbgeek.info']);
  });
  it('fails while the VPN is down instead of going out directly', async () => {
    const { seen, direct, vpn } = make(false);
    await expect(fetchText({ fetchImpl: outsideViaVpn(vpn, direct), prowlarr: P }, `${P.url}/24/download`)).rejects.toThrow('fetch failed');
    expect(seen).toEqual(['direct 192.168.1.20:9696 +key', 'vpn api.nzbgeek.info']);
  });
  it('keeps our own services direct under any name, and everything direct on a server without a VPN', async () => {
    const { seen, direct, vpn } = make();
    const f = outsideViaVpn(vpn, direct, ['https://altmount.example.com', undefined, '']);
    for (const u of ['http://altmount:8080/sabnzbd/api', 'http://100.80.1.2:7878/', 'https://altmount.example.com/sabnzbd/api', 'https://www.binsearch.info/search']) await f(u);
    expect(seen).toEqual(['direct altmount:8080', 'direct 100.80.1.2:7878', 'direct altmount.example.com', 'vpn www.binsearch.info']);
    expect(outsideViaVpn(direct, direct)).toBe(direct);
  });
});
