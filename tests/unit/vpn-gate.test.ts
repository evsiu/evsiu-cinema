import { describe, expect, it, vi } from 'vitest';
import { restreamGuard, VpnCheck } from '../../server/src/live/egress';
import { isRestream } from '../../server/src/live/iptvorg';
import { markVpnChannels } from '../../shared/channel-health';
import type { LiveChannel } from '../../shared/types';

const trace = (ip: string | null, status = 200) => (async () => (ip === null ? Promise.reject(new Error('tunnel down')) : new Response(`fl=1\nip=${ip}\nts=1`, { status }))) as unknown as typeof fetch;

describe('VPN check', () => {
  it('no proxy set up = no VPN, without any request', async () => {
    let calls = 0;
    const f = (async () => { calls++; return new Response('ip=1.1.1.1'); }) as unknown as typeof fetch;
    const v = new VpnCheck({ configured: false, viaVpn: f, direct: f });
    expect(await v.ensure()).toBe(false);
    expect(calls).toBe(0);
    expect(v.status().why).toMatch(/no VPN is set up/);
  });
  it('up when the proxy shows another address than the server', async () => {
    const v = new VpnCheck({ configured: true, viaVpn: trace('203.0.113.9'), direct: trace('198.51.100.4') });
    expect(await v.ensure()).toBe(true);
    expect(v.up()).toBe(true);
  });
  it('a plain proxy that shows the home address is not a VPN', async () => {
    const v = new VpnCheck({ configured: true, viaVpn: trace('198.51.100.4'), direct: trace('198.51.100.4') });
    expect(await v.ensure()).toBe(false);
  });
  it('a tunnel that is down (gluetun fails closed) is no VPN, and recovery counts at once', async () => {
    let ip: string | null = null;
    const via = (async () => (ip === null ? Promise.reject(new Error('down')) : new Response(`ip=${ip}`))) as unknown as typeof fetch;
    const v = new VpnCheck({ configured: true, viaVpn: via, direct: trace('198.51.100.4') });
    expect(await v.ensure()).toBe(false);
    ip = '203.0.113.9';
    expect(await v.ensure(60_000)).toBe(true); // a "no" is re-checked even when fresh
  });
  it('a fresh "yes" is reused, a stale one re-checked', async () => {
    let n = 0;
    let t = 1_000_000;
    const via = (async () => { n++; return new Response('ip=203.0.113.9'); }) as unknown as typeof fetch;
    const v = new VpnCheck({ configured: true, viaVpn: via, direct: trace('198.51.100.4'), now: () => t });
    await v.ensure();
    await v.ensure(60_000);
    expect(n).toBe(1);
    t += 61_000;
    await v.ensure(60_000);
    expect(n).toBe(2);
  });
  it('a VPN that is down is asked about every 30 s, one that is up every 5 min', async () => {
    vi.useFakeTimers();
    let ok = false;
    let asks = 0;
    const via = (async () => (asks++, ok ? new Response('ip=203.0.113.9\n') : new Response('', { status: 502 }))) as unknown as typeof fetch;
    const v = new VpnCheck({ configured: true, viaVpn: via, direct: trace('198.51.100.4') });
    v.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(v.up()).toBe(false);
    ok = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(v.up()).toBe(true);
    asks = 0;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(asks).toBe(2);
    v.stop();
    vi.useRealTimers();
  });
  it('falls back to a second address service', async () => {
    const via = (async (u: string) => (String(u).includes('cloudflare') ? new Response('nope', { status: 403 }) : new Response('203.0.113.9\n'))) as unknown as typeof fetch;
    const v = new VpnCheck({ configured: true, viaVpn: via, direct: trace('198.51.100.4') });
    expect(await v.ensure()).toBe(true);
  });
});

describe('re-stream guard', () => {
  it('refuses re-stream hosts while no VPN is up, passes everything else', async () => {
    let up = false;
    const seen: string[] = [];
    const base = (async (u: string) => { seen.push(String(u)); return new Response('ok'); }) as unknown as typeof fetch;
    const f = restreamGuard(base, isRestream, () => up);
    await expect(f('http://85.237.89.160/espn/index.m3u8')).rejects.toMatchObject({ code: 'vpn_required' });
    await expect(f('https://cdnbarinas.tvzamora.com/x.m3u8')).rejects.toMatchObject({ code: 'vpn_required' });
    expect((await f('https://official.example/x.m3u8')).ok).toBe(true);
    expect((await f('http://127.0.0.1:9999/fake.m3u8')).ok).toBe(true); // test stand-ins on loopback are never re-streams
    up = true;
    expect((await f('http://85.237.89.160/espn/index.m3u8')).ok).toBe(true);
    expect(seen).toEqual(['https://official.example/x.m3u8', 'http://127.0.0.1:9999/fake.m3u8', 'http://85.237.89.160/espn/index.m3u8']);
  });
});

describe('guide VPN marks', () => {
  const ch = (name: string, source: LiveChannel['source'] = 'iptv'): LiveChannel => ({ id: name, number: 1, name, logoSeed: name, source, programs: [] });
  it('marks only VPN-only channels, with the current state, and keeps them listed', () => {
    const g = [ch('ESPN'), ch('CNN International'), ch('ESPN', 'antenna')];
    const only = (n: string) => n === 'ESPN';
    const off = markVpnChannels(g, { only, up: () => false });
    expect(off.map((c) => c.vpn)).toEqual(['off', undefined, undefined]);
    expect(off).toHaveLength(3);
    expect(markVpnChannels(g, { only, up: () => true })[0]!.vpn).toBe('on');
    expect(markVpnChannels(g, undefined)).toBe(g);
    expect(markVpnChannels(g, { only: () => false, up: () => true })).toBe(g);
  });
});
