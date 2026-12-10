// Sports Watch stage controls: volume persistence, "never silent unless muted", unmute-on-gesture, autoplay fallback, the no-audio verdict, media keys.
import { describe, expect, it } from 'vitest';
import { UNMUTE_FALLBACK, audioVerdict, elementLevel, mediaKeyAction, mmss, readVolume, scrubWindow, setLevel, soundPlan, toggleMute, unmuteOnGesture, writeVolume } from '../../web/src/player/watchControls';

describe('volume persistence (same {v, muted} as the main player)', () => {
  it('a desktop reads its own last level, else 100; the profile level from another device is never read', () => {
    expect(readVolume({ playerVolume: 30, playerMuted: false }, () => ({ v: 72, muted: false }), true)).toEqual({ v: 72, muted: false });
    expect(readVolume({ playerVolume: 30, playerMuted: false }, () => null, true)).toEqual({ v: 100, muted: false });
    expect(readVolume(undefined, () => null, true)).toEqual({ v: 100, muted: false });
  });
  it('a phone, tablet or TV (no in-app slider) always plays at full: its own volume is the knob', () => {
    expect(readVolume({ playerVolume: 30, playerMuted: true }, () => ({ v: 25, muted: true }), false)).toEqual({ v: 100, muted: false });
    expect(readVolume(undefined, () => null, false)).toEqual({ v: 100, muted: false });
    expect(elementLevel(readVolume(undefined, () => ({ v: 10, muted: false }), false)).volume).toBe(1);
  });
  it('every play starts with sound: a mute or a 0 left from the last play does not carry over', () => {
    expect(readVolume(undefined, () => ({ v: 0, muted: false }), true)).toEqual({ v: UNMUTE_FALLBACK, muted: false });
    expect(readVolume(undefined, () => ({ v: 0, muted: true }), true)).toEqual({ v: UNMUTE_FALLBACK, muted: false });
    expect(readVolume(undefined, () => ({ v: 40, muted: true }), true)).toEqual({ v: 40, muted: false });
    expect(readVolume({ playerVolume: 30, playerMuted: true }, () => null, true)).toEqual({ v: 100, muted: false });
  });
  it('writes clamped values to the device and the profile', () => {
    let dev: unknown;
    let prof: unknown;
    const out = writeVolume({ v: 180, muted: false }, (v) => (prof = v), (v) => (dev = v));
    expect(out).toEqual({ v: 100, muted: false });
    expect(dev).toEqual(out);
    expect(prof).toEqual(out);
  });
  it('round trip: what was written is what the next stage (or the full player) reads', () => {
    let disk: { v: number; muted: boolean } | null = null;
    writeVolume({ v: 64, muted: false }, undefined, (v) => (disk = v));
    expect(readVolume(undefined, () => disk, true)).toEqual({ v: 64, muted: false });
  });
  it('slider to 0 means muted; the speaker on a stored 0 comes back to an audible level', () => {
    expect(setLevel({ v: 50, muted: false }, 0)).toEqual({ v: 0, muted: true });
    expect(toggleMute({ v: 0, muted: true })).toEqual({ v: UNMUTE_FALLBACK, muted: false });
    expect(toggleMute({ v: 70, muted: false })).toEqual({ v: 70, muted: true });
    expect(toggleMute({ v: 70, muted: true })).toEqual({ v: 70, muted: false });
  });
  it('the element level uses the main player taper and is 0 when muted', () => {
    expect(elementLevel({ v: 100, muted: false })).toEqual({ muted: false, volume: 1 });
    expect(elementLevel({ v: 50, muted: false }).volume).toBeCloseTo(0.3536, 3);
    expect(elementLevel({ v: 50, muted: true })).toEqual({ muted: true, volume: 0 });
  });
});

describe('autoplay fallback and unmute on gesture', () => {
  it('audible by default', () => {
    expect(soundPlan({ userMuted: false, autoplayBlocked: false, gesture: false })).toEqual({ muted: false, prompt: false });
  });
  it('a refused audible play starts muted with a Tap to unmute prompt', () => {
    expect(soundPlan({ userMuted: false, autoplayBlocked: true, gesture: false })).toEqual({ muted: true, prompt: true });
  });
  it('the first gesture lifts the browser mute and the prompt', () => {
    expect(unmuteOnGesture({ userMuted: false, autoplayBlocked: true, gesture: false })).toBe(true);
    expect(soundPlan({ userMuted: false, autoplayBlocked: true, gesture: true })).toEqual({ muted: false, prompt: false });
  });
  it('a person-set mute is respected: no prompt, no unmute on a key press', () => {
    expect(soundPlan({ userMuted: true, autoplayBlocked: true, gesture: false })).toEqual({ muted: true, prompt: false });
    expect(unmuteOnGesture({ userMuted: true, autoplayBlocked: true, gesture: false })).toBe(false);
    expect(unmuteOnGesture({ userMuted: false, autoplayBlocked: false, gesture: false })).toBe(false);
  });
});

describe('no-audio verdict (evidence only)', () => {
  it('waits for 5 s of real playback', () => {
    expect(audioVerdict({ playingMs: 4000, paused: false, decodedBytes: 0 })).toBe('wait');
    expect(audioVerdict({ playingMs: 9000, paused: true, decodedBytes: 0 })).toBe('wait');
  });
  it('decoded counter decides where the engine has one', () => {
    expect(audioVerdict({ playingMs: 6000, paused: false, decodedBytes: 0 })).toBe('silent');
    expect(audioVerdict({ playingMs: 6000, paused: false, decodedBytes: 48000 })).toBe('ok');
  });
  it('a native HLS engine with an empty audio list is silent; with tracks it is fine', () => {
    expect(audioVerdict({ playingMs: 6000, paused: false, nativeTracks: 0 })).toBe('silent');
    expect(audioVerdict({ playingMs: 6000, paused: false, nativeTracks: 2 })).toBe('ok');
  });
  it('no counter and no list = unknown, never a claim', () => {
    expect(audioVerdict({ playingMs: 60000, paused: false })).toBe('unknown');
  });
});

describe('platform keys and the scrub window', () => {
  it('maps media keys and leaves the arrows to the D-pad', () => {
    expect(mediaKeyAction({ key: 'MediaPlayPause' })).toBe('toggle');
    expect(mediaKeyAction({ keyCode: 179 })).toBe('toggle');
    expect(mediaKeyAction({ key: 'AudioVolumeUp' })).toBe('volUp');
    expect(mediaKeyAction({ keyCode: 448 })).toBe('volDown');
    expect(mediaKeyAction({ key: 'm' })).toBe('mute');
    expect(mediaKeyAction({ key: 'MediaFastForward' })).toBe('fwd10');
    expect(mediaKeyAction({ key: 'ArrowUp' })).toBeNull();
    expect(mediaKeyAction({ key: 'Enter' })).toBeNull();
  });
  it('window math: at live, behind live, no window', () => {
    expect(scrubWindow({ start: 100, end: 160 }, 160)).toMatchObject({ atLive: true, behind: 0, pos: 1 });
    expect(scrubWindow({ start: 100, end: 160 }, 130)).toMatchObject({ atLive: false, behind: 30, pos: 0.5 });
    expect(scrubWindow(null, 5)).toMatchObject({ atLive: true, span: 0 });
    expect(mmss(75)).toBe('1:15');
  });
});
