// What you click is what happens (9 Dec 2026): the pure rules behind it.
//  - one player per target (PlayDock playTargetKey): a new title / episode / channel / extra is a new player, a lane switch is not;
//  - a control that appears by itself (Skip intro, Up Next) never takes the ring out from under a key just pressed (okPress selfFocusAllowed);
//  - coming back to the tab never reloads the page under the click that brought you back (updateCheck).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { playTargetKey } from '../../web/src/player/playTarget';
import { SELF_FOCUS_QUIET_MS, selfFocusAllowed } from '../../web/src/nav/okPress';

describe('one player per target', () => {
  it('a different title, episode, channel or extra is a different player', () => {
    const film = playTargetKey('/play/tmdb-movie-791523', '');
    const channel = playTargetKey('/play/jf-1e43a56d20aeec6e3db72ca812fe7f5a', '?channel=1');
    expect(film).not.toBe(channel);
    expect(playTargetKey('/play/s-orbit', '?episode=e1')).not.toBe(playTargetKey('/play/s-orbit', '?episode=e2'));
    expect(playTargetKey('/play/m-x', '')).not.toBe(playTargetKey('/play/m-x', '?extra=trailer'));
    expect(playTargetKey('/play/ch-1', '?channel=1')).not.toBe(playTargetKey('/play/ch-2', '?channel=1'));
  });
  it('a lane switch, the flow flag or the order of the query keeps the same player', () => {
    expect(playTargetKey('/play/m-x', '?lane=now')).toBe(playTargetKey('/play/m-x', '?lane=best'));
    expect(playTargetKey('/play/s-a', '?episode=e2&flow=1&lane=best')).toBe(playTargetKey('/play/s-a', '?lane=now&episode=e2'));
  });
  it('the dock renders the player with that key', () => {
    const src = readFileSync(fileURLToPath(new URL('../../web/src/player/PlayDock.tsx', import.meta.url)), 'utf8');
    expect(src).toMatch(/<PlayerPage key=\{playTargetKey\(dock\.pathname, dock\.search\)\} \/>/);
  });
});

describe('a control that appears by itself and the key just pressed', () => {
  it('waits while a key was pressed a moment ago', () => {
    expect(selfFocusAllowed(1000, 1100, 900)).toBe('wait');
    expect(selfFocusAllowed(1000, 900 + SELF_FOCUS_QUIET_MS, 900)).toBe('now');
  });
  it('never takes the ring once a key was pressed after it appeared', () => {
    expect(selfFocusAllowed(1000, 5000, 1200)).toBe('never');
  });
  it('takes it at once when the remote has been quiet', () => {
    expect(selfFocusAllowed(10_000, 10_050, -1e9)).toBe('now');
  });
});

describe('updates never reload under a press', () => {
  const src = readFileSync(fileURLToPath(new URL('../../web/src/app/updateCheck.ts', import.meta.url)), 'utf8');
  it('coming back to the tab only checks; the reload waits for a page change or a hidden tab', () => {
    expect(src).not.toMatch(/visibilityState === 'visible'\) void check\(\)\.then\(maybeReload\)/);
    expect(src).toMatch(/if \(document\.visibilityState === 'visible'\) void check\(\);\s*else maybeReload\(\);/);
  });
  it('the start-up reload is skipped once the person has pressed or clicked anything', () => {
    expect(src).toMatch(/if \(first && !acted && startupReload\(/);
  });
});
