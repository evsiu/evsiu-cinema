import { describe, expect, it } from 'vitest';
import { ChannelHealth, DEFAULT_CHANNEL_HEALTH, markDeadChannels, orderByHealth } from '../../shared/channel-health';
import { prepareNotice } from '../../shared/prepare-stage';
import type { LiveChannel } from '../../shared/types';

const ch = (name: string, extra: Partial<LiveChannel> = {}): LiveChannel => ({ id: name, name, ...extra }) as unknown as LiveChannel;

describe('ChannelHealth', () => {
  it('one failure does not kill a channel, a second inside the window does', () => {
    let t = 0;
    const h = new ChannelHealth(DEFAULT_CHANNEL_HEALTH, () => t);
    expect(h.fail('Desert 3', 'play-500')).toBe(false);
    expect(h.isDead('Desert 3')).toBe(false);
    t += 60_000;
    expect(h.fail(' desert 3 ', 'segment-404')).toBe(true);
    expect(h.isDead('DESERT 3')).toBe(true);
    expect(h.why('Desert 3')).toBe('segment-404');
  });
  it('failures outside the window do not add up', () => {
    let t = 0;
    const h = new ChannelHealth(DEFAULT_CHANNEL_HEALTH, () => t);
    h.fail('A', 'play-500');
    t += DEFAULT_CHANNEL_HEALTH.windowMs + 1;
    expect(h.fail('A', 'play-500')).toBe(false);
  });
  it('all-down kills at once, the flag lapses, and repeat deaths last longer', () => {
    let t = 0;
    const h = new ChannelHealth(DEFAULT_CHANNEL_HEALTH, () => t);
    expect(h.fail('B', 'all-down')).toBe(true);
    t += DEFAULT_CHANNEL_HEALTH.deadMs + 1;
    expect(h.isDead('B')).toBe(false);
    expect(h.fail('B', 'all-down')).toBe(true);
    t += DEFAULT_CHANNEL_HEALTH.deadMs + 1;
    expect(h.isDead('B')).toBe(true);
  });
  it('ok clears the flag and bumps the version', () => {
    const h = new ChannelHealth();
    h.fail('C', 'all-down');
    const v = h.version;
    h.ok('C');
    expect(h.isDead('C')).toBe(false);
    expect(h.version).toBe(v + 1);
  });
});

describe('guide decoration', () => {
  it('returns the same array when nothing is dead and marks only dead channels', () => {
    const h = new ChannelHealth();
    const list = [ch('A'), ch('B')];
    expect(markDeadChannels(list, h)).toBe(list);
    h.fail('B', 'all-down');
    const out = markDeadChannels(list, h);
    expect(out.map((c) => !!c.dead)).toEqual([false, true]);
  });
  it('orders dead channels last but leaves favourites in place', () => {
    const l = [ch('A', { dead: true }), ch('B'), ch('C', { dead: true, favorite: true })] as (LiveChannel & { favorite?: boolean })[];
    expect(orderByHealth(l).map((c) => c.name)).toEqual(['B', 'C', 'A']);
  });
});

describe('prepareNotice', () => {
  it('maps stages to the Prepare view notices', () => {
    expect(prepareNotice('importing')).toBe('importing');
    expect(prepareNotice('failed-download')).toBe('try-another');
    expect(prepareNotice('import-blocked')).toBe('try-another');
    expect(prepareNotice('downloading')).toBeNull();
  });
});

describe('hideUnplayable: HEVC-only channels leave the list where the player cannot show them', () => {
  it('browser: hidden (a favourite stays greyed); TV app: kept; antenna: never touched', async () => {
    const { hideUnplayable } = await import('../../shared/channel-health');
    const ch = (name: string, extra: object = {}) => ({ id: name, number: '1', name, programs: [], ...extra }) as never;
    const list = [ch('A'), ch('H'), ch('HF', { favorite: true }), ch('HA', { source: 'antenna' })];
    const p = { hevcOnly: (n: string) => n.startsWith('H') };
    const web = hideUnplayable(list, p, false) as { name: string; dead?: boolean }[];
    expect(web.map((c) => c.name)).toEqual(['A', 'HF', 'HA']);
    expect(web.find((c) => c.name === 'HF')!.dead).toBe(true);
    expect(hideUnplayable(list, p, true)).toBe(list);
    expect(hideUnplayable(list, undefined, false)).toBe(list);
  });
});
