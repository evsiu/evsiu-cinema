import { describe, expect, it } from 'vitest';
import { guardTextTracks } from '../../web/src/player/trackGuard';

// Spider-Man (9 Dec 2026): Chrome switched the first <track> (a sideloaded Arabic file) on by itself after the player set the modes
class FakeList extends EventTarget {
  items: { id: string; mode: TextTrackMode }[] = [];
  [Symbol.iterator]() {
    return this.items[Symbol.iterator]();
  }
  get length() {
    return this.items.length;
  }
}
const fake = (ids: string[]) => {
  const list = new FakeList();
  list.items = ids.map((id) => ({ id, mode: 'disabled' as TextTrackMode }));
  return { video: { textTracks: list } as unknown as HTMLVideoElement, list };
};

describe('only the picked subtitles show', () => {
  it('a track the browser switches on later is switched off again; the picked one stays on', () => {
    const { video, list } = fake(['sub-0', 'sub-6']);
    const stop = guardTextTracks(video, (tt) => tt.id === 'sub-6');
    expect(list.items.map((t) => t.mode)).toEqual(['disabled', 'showing']);
    list.items[0].mode = 'showing';
    list.dispatchEvent(new Event('change'));
    expect(list.items.map((t) => t.mode)).toEqual(['disabled', 'showing']);
    stop();
  });
  it('with nothing picked, a track added later (hls.js captions) stays off', () => {
    const { video, list } = fake(['sub-0']);
    const stop = guardTextTracks(video, () => false);
    list.items.push({ id: '', mode: 'showing' });
    list.dispatchEvent(new Event('addtrack'));
    expect(list.items.every((t) => t.mode === 'disabled')).toBe(true);
    stop();
  });
});
