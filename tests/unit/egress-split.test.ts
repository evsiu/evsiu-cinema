import { describe, expect, it } from 'vitest';
import { DEFAULT_DIRECT_HOSTS, directHosts, splitFetch } from '../../server/src/live/egress';

// ESPN refuses the VPN exit (HTTP 403 since 6 Dec 2026), which hid every score and standing: its hosts go direct, everything else keeps the VPN
describe('sports egress split', () => {
  const tag = (name: string) => (async () => new Response(name)) as unknown as typeof fetch;
  const f = splitFetch(tag('vpn'), tag('direct'), DEFAULT_DIRECT_HOSTS);
  const via = async (u: string | URL) => (await f(u)).text();
  it('ESPN hosts and subdomains go direct, as a string or a URL', async () => {
    expect(await via('https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard')).toBe('direct');
    expect(await via(new URL('https://sports.core.api.espn.com/v2/x'))).toBe('direct');
    expect(await via('https://a.espncdn.com/i/teamlogos/nfl/500/kc.png')).toBe('direct');
  });
  it('every other host keeps the VPN (no look-alike suffix match)', async () => {
    expect(await via('https://api.openf1.org/v1/meetings')).toBe('vpn');
    expect(await via('https://notespn.com/x')).toBe('vpn');
    expect(await via('https://espn.com.evil.example/x')).toBe('vpn');
    expect(await via('not a url')).toBe('vpn');
  });
  it('EGRESS_DIRECT_HOSTS overrides the list; off sends everything through the VPN', () => {
    expect(directHosts(undefined)).toEqual(DEFAULT_DIRECT_HOSTS);
    expect(directHosts('')).toEqual(DEFAULT_DIRECT_HOSTS);
    expect(directHosts('off')).toEqual([]);
    expect(directHosts(' .Example.com, other.org ')).toEqual(['example.com', 'other.org']);
    const v = tag('vpn');
    expect(splitFetch(v, tag('direct'), [])).toBe(v);
  });
});
