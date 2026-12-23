import { describe, expect, it } from 'vitest';
import { commandPath, parseTestCommand, safePath } from '../../shared/testmode';
import { TestModes } from '../../server/src/testmode';
import { deviceName } from '../../web/src/app/testMode';

describe('test mode', () => {
  it('only this app\'s own screens', () => {
    expect(safePath('/settings/playback')).toBe('/settings/playback');
    expect(safePath('/title/movie/m-1?x=1')).toBe('/title/movie/m-1?x=1');
    for (const bad of ['//evil.com', 'https://x', 'javascript:alert(1)', '/a/../b', '/a\\b', 'settings', '/a b', '/<x>']) expect(safePath(bad)).toBeNull();
    expect(parseTestCommand({ kind: 'install', url: 'x' })).toBeNull();
    expect(parseTestCommand({ kind: 'play', titleId: 'm-634649' })).toEqual({ kind: 'play', titleId: 'm-634649' });
    expect(parseTestCommand({ kind: 'play', titleId: 'a/b' })).toBeNull();
    expect(commandPath({ kind: 'play', titleId: 's-1', episodeId: 'e 2' })).toBe('/play/s-1?episode=e%202');
  });
  it('remote keys inside the app (never Home / Power) and a command line for the TV app, which move nowhere', () => {
    expect(parseTestCommand({ kind: 'key', key: 'OK' })).toEqual({ kind: 'key', key: 'ok' });
    for (const k of ['home', 'power', 'settings', 3]) expect(parseTestCommand({ kind: 'key', key: k })).toBeNull();
    expect(parseTestCommand({ kind: 'shell', id: 'p1', cmd: 'getprop | grep adb' })).toEqual({ kind: 'shell', id: 'p1', cmd: 'getprop | grep adb' });
    expect(parseTestCommand({ kind: 'shell', id: 'bad id', cmd: 'id' })).toMatchObject({ kind: 'shell', cmd: 'id', id: expect.stringMatching(/^c[0-9a-z]+$/) });
    for (const cmd of ['', '   ', 'x'.repeat(2001), 'id\u0000rm', 7]) expect(parseTestCommand({ kind: 'shell', id: 'p1', cmd })).toBeNull();
    expect(parseTestCommand({ kind: 'bench', css: '*{display:none}' })).toEqual({ kind: 'bench' }); // it takes no styles or code from outside
    expect(commandPath({ kind: 'bench' })).toBeNull();
    expect(commandPath({ kind: 'key', key: 'ok' })).toBeNull();
    expect(commandPath({ kind: 'shell', id: 'p1', cmd: 'id' })).toBeNull();
  });
  it('ends by itself, at most an hour, commands only while on', () => {
    let t = 0;
    const m = new TestModes(() => t);
    expect(m.send('zidoo', { kind: 'open', path: '/' })).toBe(false); // not switched on: refused
    expect(m.arm('zidoo', 'Z9X 8K', 'edison', 600)!.until).toBe(60 * 60_000); // capped at 60 min
    expect(m.send('zidoo', { kind: 'open', path: '/settings' })).toBe(true);
    expect(m.next('zidoo')).toEqual({ cmd: { kind: 'open', path: '/settings' }, until: 3_600_000 });
    expect(m.next('zidoo')).toEqual({ until: 3_600_000 });
    t = 3_600_000;
    expect(m.next('zidoo')).toBeNull();
    expect(m.send('zidoo', { kind: 'open', path: '/' })).toBe(false);
    m.arm('zidoo', 'Z9X 8K', 'edison', 10);
    m.arm('zidoo', 'Z9X 8K', 'edison', 0);
    expect(m.list()).toEqual([]);
  });
});

describe('test mode device name', () => {
  it('names the TV', () => {
    expect(deviceName('Mozilla/5.0 (Android 11; Mobile; rv:162.0) Gecko/162.0 Firefox/162.0 evsiuCinemaTV/0.18.7 evsiuModel/Z9X_8K')).toBe('Z9X 8K');
    expect(deviceName('Mozilla/5.0 (Linux; Android 11; Z9X 8K Build/RD2A.211001.002; wv) AppleWebKit/537.36 Chrome/83.0.4103.120')).toBe('Z9X 8K');
    expect(deviceName('Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7633) AppleWebKit/537.36')).toBe('AFTMM');
    expect(deviceName('Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5)')).toBe('Samsung TV');
  });
});
