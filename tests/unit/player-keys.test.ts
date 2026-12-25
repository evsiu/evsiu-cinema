// The player's remote-key state machine (web/src/player/playerKeys.ts): key classification (DOM-translated, Tizen / webOS, raw Android
// KeyEvent codes) and what the player does with each key in each state. The Fire TV bug: Down with the bar hidden opened the TOP tab strip.
import { describe, expect, it } from 'vitest';
import { classifyKey, decideKey, type KeyEnv } from '../../web/src/player/playerKeys';

const ev = (key: string, keyCode: number) => ({ key, keyCode });
const env = (o: Partial<KeyEnv> = {}): KeyEnv => ({ shown: true, live: false, held: false, menu: 'none', zone: 'scrub', atTop: false, atBottom: false, ...o });

describe('classifyKey', () => {
  it('DOM-translated remote keys (what the Fire TV WebView sends)', () => {
    expect(classifyKey(ev('ArrowUp', 38))).toBe('up');
    expect(classifyKey(ev('ArrowDown', 40))).toBe('down');
    expect(classifyKey(ev('ArrowLeft', 37))).toBe('left');
    expect(classifyKey(ev('ArrowRight', 39))).toBe('right');
    expect(classifyKey(ev('Enter', 13))).toBe('ok');
    expect(classifyKey(ev('MediaPlayPause', 179))).toBe('playpause');
    expect(classifyKey(ev('MediaPlay', 415))).toBe('play');
    expect(classifyKey(ev('MediaFastForward', 417))).toBe('ff');
    expect(classifyKey(ev('MediaRewind', 412))).toBe('rew');
    expect(classifyKey(ev(' ', 32))).toBe('playpause');
    expect(classifyKey(ev('Escape', 27))).toBe('back');
    expect(classifyKey(ev('ContextMenu', 93))).toBe('menu');
  });
  it('raw Android KeyEvent codes (no key name)', () => {
    for (const [code, want] of [[19, 'up'], [20, 'down'], [21, 'left'], [22, 'right'], [23, 'ok'], [4, 'back'], [85, 'playpause'], [126, 'play'], [127, 'pause'], [90, 'ff'], [89, 'rew'], [82, 'menu'], [166, 'chup'], [167, 'chdown'], [272, 'ff'], [273, 'rew']] as const) {
      expect(classifyKey(ev('', code))).toBe(want);
      expect(classifyKey(ev('Unidentified', code))).toBe(want);
    }
  });
  it('Tizen: keyCode 19 with a name is Pause, never Up', () => {
    expect(classifyKey(ev('MediaPause', 19))).toBe('pause');
    expect(classifyKey(ev('Pause', 19))).toBe('pause');
    expect(classifyKey(ev('MediaStop', 413))).toBe(null);
  });
  it('LG webOS: Pause (19) and Stop (413) pause, never move up, whatever name the engine gives them', () => {
    for (const k of ['', 'Unidentified', 'Pause', 'MediaPause']) expect(classifyKey(ev(k, 19), true)).toBe('pause');
    expect(classifyKey(ev('Unidentified', 413), true)).toBe('pause');
    expect(classifyKey(ev('Unidentified', 415), true)).toBe('play');
    expect(classifyKey(ev('Unidentified', 412), true)).toBe('rew');
    expect(classifyKey(ev('Unidentified', 417), true)).toBe('ff');
    expect(classifyKey(ev('Unidentified', 461), true)).toBe('back');
    expect(classifyKey(ev('Unidentified', 33), true)).toBe('chup');
    expect(classifyKey(ev('Unidentified', 34), true)).toBe('chdown');
    // the arrows stay arrows on the TV
    expect(classifyKey(ev('ArrowUp', 38), true)).toBe('up');
  });
  it('ordinary keys are not player keys', () => {
    expect(classifyKey(ev('a', 65))).toBe(null);
    expect(classifyKey(ev('b', 66))).toBe(null); // raw Android 66 is Enter only without a name
  });
});

describe('Down / Up', () => {
  it('Down with the bar hidden reveals the BOTTOM bar (cursor on the primary control), never the top strip', () => {
    const a = decideKey('down', env({ shown: false, zone: 'none' }));
    expect(a).toEqual({ consume: true, focusPrimary: true });
    expect(a.openStrip).toBeUndefined();
  });
  it('Up with the bar hidden reveals the bar too (the top bar is only reached from the bar\'s top edge)', () => {
    expect(decideKey('up', env({ shown: false, zone: 'btns' }))).toEqual({ consume: true, focusPrimary: true });
  });
  it('Up from the bar\'s top edge opens the tab strip; Up from a lower row moves up (engine)', () => {
    expect(decideKey('up', env({ zone: 'scrub', atTop: true }))).toEqual({ consume: true, openStrip: true });
    expect(decideKey('up', env({ zone: 'btns', atTop: false })).consume).toBe(false);
  });
  it('Down at the bar\'s bottom edge does nothing (it used to open the top strip); elsewhere the engine moves down', () => {
    expect(decideKey('down', env({ zone: 'btns', atBottom: true }))).toEqual({ consume: true });
    expect(decideKey('down', env({ zone: 'scrub', atBottom: false })).consume).toBe(false);
  });
  it('inside the strip, a panel, the More row or the volume slider the engine / the control keeps its arrows', () => {
    for (const zone of ['strip', 'panel', 'more', 'vol'] as const) for (const k of ['up', 'down', 'left', 'right'] as const) expect(decideKey(k, env({ zone, menu: 'strip', atTop: true, atBottom: true })).consume).toBe(false);
  });
  it('a lost cursor comes back on the first arrow, no other effect', () => {
    expect(decideKey('left', env({ zone: 'none' }))).toEqual({ consume: true, focusPrimary: true });
  });
  it('OK on a card (Skip Intro / Up Next) presses it, bar shown or hidden (it used to pause with the bar hidden)', () => {
    expect(decideKey('ok', env({ shown: false, zone: 'card' })).consume).toBe(false);
    expect(decideKey('ok', env({ shown: true, zone: 'card' })).consume).toBe(false);
    expect(decideKey('ok', env({ shown: true, zone: 'card', held: true })).consume).toBe(true);
  });
  it('a card (Skip / Up Next) with the bar hidden keeps its own arrows; Down goes to the bar', () => {
    expect(decideKey('left', env({ shown: false, zone: 'card' })).consume).toBe(false);
    expect(decideKey('down', env({ shown: false, zone: 'card' }))).toEqual({ consume: true, focusPrimary: true });
  });
  it('a modal owns every arrow and OK', () => {
    for (const k of ['up', 'down', 'left', 'right', 'ok'] as const) expect(decideKey(k, env({ zone: 'modal', shown: false })).consume).toBe(false);
  });
});

describe('Left / Right / OK', () => {
  it('Left / Right with the bar hidden reveal the bar and take one seek step, on Live too (a live channel rewinds like a film)', () => {
    expect(decideKey('right', env({ shown: false, zone: 'none' }))).toEqual({ consume: true, focusPrimary: true, step: 'right' });
    expect(decideKey('left', env({ shown: false, zone: 'none', live: true }))).toEqual({ consume: true, focusPrimary: true, step: 'left' });
  });
  it('Left / Right with the bar shown are the focused control\'s (the scrub bar seeks, buttons move)', () => {
    expect(decideKey('left', env({ zone: 'scrub' })).consume).toBe(false);
  });
  it('OK with the bar hidden toggles play / pause and shows the bar; shown: the focused control\'s own', () => {
    expect(decideKey('ok', env({ shown: false }))).toEqual({ consume: true, focusPrimary: true, toggle: 'toggle' });
    expect(decideKey('ok', env({ shown: true, zone: 'btns' })).consume).toBe(false);
  });
  it('a held OK (Select long press) never repeats an action', () => {
    expect(decideKey('ok', env({ held: true, shown: true, zone: 'btns' }))).toEqual({ consume: true });
    expect(decideKey('ok', env({ held: true, shown: false }))).toEqual({ consume: true });
  });
});

describe('media, menu, Live', () => {
  it('play / pause keys always act, whatever has focus', () => {
    expect(decideKey('playpause', env({ zone: 'panel' }))).toEqual({ consume: true, toggle: 'toggle' });
    expect(decideKey('play', env())).toEqual({ consume: true, toggle: 'play' });
    expect(decideKey('pause', env())).toEqual({ consume: true, toggle: 'pause' });
  });
  it('fast-forward / rewind are 30 s, on Live too (inside what is kept)', () => {
    expect(decideKey('ff', env())).toEqual({ consume: true, skip: 30 });
    expect(decideKey('rew', env())).toEqual({ consume: true, skip: -30 });
    expect(decideKey('rew', env({ live: true }))).toEqual({ consume: true, skip: -30 });
  });
  it('channel keys zap on Live only', () => {
    expect(decideKey('chup', env({ live: true }))).toEqual({ consume: true, zap: -1 });
    expect(decideKey('chdown', env({ live: true }))).toEqual({ consume: true, zap: 1 });
    expect(decideKey('chup', env()).consume).toBe(false);
  });
  it('Menu opens the tab strip, and closes it again', () => {
    expect(decideKey('menu', env({ shown: false }))).toEqual({ consume: true, openStrip: true });
    expect(decideKey('menu', env({ menu: 'strip' }))).toEqual({ consume: true, closeMenus: true, focusPrimary: true });
  });
  it('Back is the back stack\'s, not this machine\'s', () => {
    expect(decideKey('back', env()).consume).toBe(false);
  });
});
