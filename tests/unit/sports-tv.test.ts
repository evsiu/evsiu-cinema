import { describe, expect, it } from 'vitest';
import { channelForBroadcast, isSportsChannel, isSportsRecording } from '../../shared/sports';

const now = Date.parse('2026-10-26T20:00:00Z');
const iso = (h: number) => new Date(now + h * 3600_000).toISOString();

describe('sports on TV', () => {
  it('knows a sports channel by category, name, or what is airing', () => {
    expect(isSportsChannel({ id: '1', name: 'Random', group: 'Sports' }, now)).toBe(true);
    expect(isSportsChannel({ id: '2', name: 'ESPN2 HD' }, now)).toBe(true);
    expect(isSportsChannel({ id: '3', name: 'Channel 9', programs: [{ start: iso(-1), end: iso(1), title: 'NBA: Celtics at Heat' }] }, now)).toBe(true);
    expect(isSportsChannel({ id: '4', name: 'Channel 9', programs: [{ start: iso(1), end: iso(2), title: 'NBA: Celtics at Heat' }] }, now)).toBe(false);
    expect(isSportsChannel({ id: '5', name: 'Cooking Now', group: 'Entertainment' }, now)).toBe(false);
  });
  it('knows a sports recording', () => {
    expect(isSportsRecording({ title: 'UFC 320 Prelims' })).toBe(true);
    expect(isSportsRecording({ title: 'News at Six', channelName: 'Fox Sports 1' })).toBe(true);
    expect(isSportsRecording({ title: 'Bake Off' })).toBe(false);
    expect(isSportsRecording({ title: 'Bake Off' }, true)).toBe(true);
  });
  it('matches a game to the channel that carries it', () => {
    const ch = [{ id: 'a', name: 'ABC' }, { id: 'e', name: 'ESPN 2 HD' }, { id: 'n', name: 'NBC Sports' }];
    expect(channelForBroadcast('ESPN2', ch)?.id).toBe('e');
    expect(channelForBroadcast('TNT, ESPN2', ch)?.id).toBe('e'); // the first network that is on the list
    expect(channelForBroadcast('TNT, ESPN', ch)).toBeUndefined(); // ESPN 2 is another channel
    expect(channelForBroadcast('Peacock', ch)).toBeUndefined();
    expect(channelForBroadcast(undefined, ch)).toBeUndefined();
  });
});
