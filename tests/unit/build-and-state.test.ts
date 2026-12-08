import { describe, expect, it } from 'vitest';
import { buildDiffers } from '../../web/src/app/updateCheck';
import { gameState } from '../../shared/game-state';

describe('update check: does the server serve a different web build', () => {
  const loaded = { sha: 'e8fe963', time: '2026-11-05T16:45:00Z' };
  it('compares the commit when both are known', () => {
    expect(buildDiffers(loaded, { sha: 'e8fe963', time: '2026-11-05T16:50:00Z' })).toBe(false);
    expect(buildDiffers(loaded, { sha: 'abc1234', time: '2026-11-05T17:00:00Z' })).toBe(true);
  });
  it('falls back to the build time when a commit is unknown', () => {
    expect(buildDiffers({ sha: 'unknown', time: 'A' }, { sha: 'unknown', time: 'A' })).toBe(false);
    expect(buildDiffers({ sha: 'unknown', time: 'A' }, { sha: 'unknown', time: 'B' })).toBe(true);
  });
  it('never claims a difference for a dev or packaged build, or when the server did not say', () => {
    expect(buildDiffers({ sha: 'dev', time: '' }, { sha: 'abc1234', time: 'x' })).toBe(false);
    expect(buildDiffers({ sha: 'packaged', time: 'x' }, { sha: 'abc1234', time: 'y' })).toBe(false);
    expect(buildDiffers(loaded, null)).toBe(false);
  });
});

describe('game page state', () => {
  it('a game whose status line says Final is finished, never LIVE', () => {
    expect(gameState({ state: 'in', detail: 'Final' })).toBe('post');
    expect(gameState({ state: 'in', detail: 'Final/OT' })).toBe('post');
    expect(gameState({ state: 'in', detail: 'Q3 5:42' })).toBe('in');
    expect(gameState({ state: 'post', detail: 'Final' })).toBe('post');
    expect(gameState({ state: 'pre', detail: '7:30 PM' })).toBe('pre');
  });
});
