import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// The web player needs hls.js's alternate-audio renditions: a converted sound track is served by the BFF as its own
// rendition next to Jellyfin's video-only picture (server/src/playback/audiohls.ts). hls.js/light drops them, which played
// E-AC-3 titles on Chrome with no sound at all (7 Dec 2026).
describe('hls.js build', () => {
  it('the web build does not swap hls.js for hls.js/light', () => {
    const cfg = readFileSync(new URL('../../web/vite.config.ts', import.meta.url), 'utf8');
    expect(cfg).not.toMatch(/replacement:\s*'hls\.js\/light'/);
    expect(cfg).not.toMatch(/\['hls\.js\/light'\]/);
  });
  it('the full build exposes alternate audio tracks', async () => {
    const pkg = JSON.parse(readFileSync(new URL('../../node_modules/hls.js/package.json', import.meta.url), 'utf8')) as { exports: Record<string, unknown> };
    expect(pkg.exports['.']).toBeTruthy();
    const src = readFileSync(new URL('../../node_modules/hls.js/dist/hls.mjs', import.meta.url), 'utf8');
    expect(src).toContain('AudioTrackController');
  });
});
