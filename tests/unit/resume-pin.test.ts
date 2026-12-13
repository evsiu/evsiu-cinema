import { describe, expect, it } from 'vitest';
import { ResumePinner, resumePinConfigFromEnv, resumeWindow } from '../../server/src/playback/resume-pin';

const MB = 1024 * 1024;
const cfg = { url: 'http://am:8080', apiKey: 'k', root: '/mnt/mount', backBytes: 16 * MB, aheadBytes: 160 * MB, ffprobe: null, timeoutMs: 1000 };

describe('resumePinConfigFromEnv', () => {
  it('needs AltMount and a mount root, and RESUME_PIN=off turns it off', () => {
    const env = { ALTMOUNT_URL: 'http://am:8080/', ALTMOUNT_API_KEY: 'k', RCLONE_MOUNT_ROOT: '/mnt/mount/' };
    expect(resumePinConfigFromEnv(env)).toMatchObject({ url: 'http://am:8080', root: '/mnt/mount', backBytes: 16 * MB, aheadBytes: 160 * MB });
    expect(resumePinConfigFromEnv({ ...env, RESUME_PIN: 'off' })).toBeNull();
    expect(resumePinConfigFromEnv({ ALTMOUNT_URL: 'x', ALTMOUNT_API_KEY: 'k' })).toBeNull();
    expect(resumePinConfigFromEnv({ ALTMOUNT_URL: 'x', ALTMOUNT_API_KEY: 'k', WARM_ROOTS: '/a,/b' })?.root).toBe('/a');
  });
});

describe('resumeWindow', () => {
  const film = { sizeBytes: 42_000 * MB, durationSec: 9000 };
  it('pins around the keyframe the resume starts from', () => {
    expect(resumeWindow(cfg, { ...film, positionSec: 341 }, 1600 * MB)).toEqual({ from: 1584 * MB, to: 1760 * MB });
  });
  it('estimates from the position (wider) when the index could not be read', () => {
    const w = resumeWindow(cfg, { ...film, positionSec: 4500 }, null)!;
    const mid = 21_000 * MB;
    expect(w.from).toBe(mid - 16 * MB - Math.floor(42_000 * MB * 0.005));
    expect(w.to).toBe(mid + 160 * MB + Math.floor(42_000 * MB * 0.005));
  });
  it('skips the first minute (the head pin has it) and a finished play', () => {
    expect(resumeWindow(cfg, { ...film, positionSec: 30 }, 0)).toBeNull();
    expect(resumeWindow(cfg, { ...film, positionSec: 8800 }, 0)).toBeNull();
    expect(resumeWindow(cfg, { sizeBytes: 0, durationSec: 0, positionSec: 400 }, 0)).toBeNull();
  });
});

describe('ResumePinner', () => {
  it("posts AltMount's path for the window and reads the answer", async () => {
    const calls: { url: string; body: unknown; key: string }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)), key: (init.headers as Record<string, string>)['x-api-key'] });
      return new Response(JSON.stringify({ pinned: 240, cached: 238 }), { status: 200 });
    }) as unknown as typeof fetch;
    const p = new ResumePinner(cfg, { fetchImpl, localPath: async () => '/mnt/mount/movies/Rel/film.mkv', keyframePos: async () => 1600 * MB });
    expect(await p.pin({ path: '/media/movies/Film (2026)/Film.mkv', positionSec: 341, sizeBytes: 42_000 * MB, durationSec: 9000 })).toEqual({ pinned: 240, cached: 238 });
    expect(calls).toEqual([{ url: 'http://am:8080/api/evsiu/pin', key: 'k', body: { path: '/movies/Rel/film.mkv', from: 1584 * MB, to: 1760 * MB, slot: 'resume' } }]);
  });
  it('does nothing for a file outside the mount, a short play, or an AltMount without the route', async () => {
    let n = 0;
    const fetch404 = (async () => (n++, new Response('', { status: 404 }))) as unknown as typeof fetch;
    const outside = new ResumePinner(cfg, { fetchImpl: fetch404, localPath: async () => '/srv/local/film.mkv' });
    expect(await outside.pin({ path: 'x', positionSec: 900, sizeBytes: 10 * MB * 1000, durationSec: 7200 })).toBeNull();
    const inside = new ResumePinner(cfg, { fetchImpl: fetch404, localPath: async () => '/mnt/mount/movies/a.mkv', keyframePos: async () => null });
    expect(await inside.pin({ path: 'x', positionSec: 20, sizeBytes: 10_000 * MB, durationSec: 7200 })).toBeNull();
    expect(n).toBe(0);
    expect(await inside.pin({ path: 'x', positionSec: 900, sizeBytes: 10_000 * MB, durationSec: 7200 })).toBeNull();
    expect(n).toBe(1);
  });
});
