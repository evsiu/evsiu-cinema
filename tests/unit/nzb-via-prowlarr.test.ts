import { describe, expect, it } from 'vitest';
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
