import { describe, expect, it } from 'vitest';
import { soundTogglePatch } from '../../web/src/components/previewGain';

describe('speaker button on a preview', () => {
  it('muting just turns sound off', () => expect(soundTogglePatch(true, 60)).toEqual({ previewSound: false }));
  it('unmuting at a normal level just turns sound on', () => expect(soundTogglePatch(false, 40)).toEqual({ previewSound: true }));
  it('unmuting while the level is 0 (slider dragged to 0, or playback muted) comes back at 60 % so it is actually audible', () => {
    expect(soundTogglePatch(false, 0)).toEqual({ previewSound: true, previewVolume: 60, previewVolumeMode: 'custom' });
  });
});
