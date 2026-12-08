import { afterEach, describe, expect, it } from 'vitest';
import { TranscodeKeepAlive } from '../../server/src/playback/keepalive';

describe('TranscodeKeepAlive (Jellyfin kills a quiet HLS job after 60 s)', () => {
  let ka: TranscodeKeepAlive | null = null;
  afterEach(() => ka?.stop());

  it('pings every tracked play with its own token, through a quiet player', async () => {
    let t = 0;
    const pings: string[] = [];
    ka = new TranscodeKeepAlive(async (token, id) => void pings.push(`${token}:${id}`), { now: () => t, idleMs: 600_000 });
    ka.track('ps1', 'tokA');
    ka.track('ps2', 'tokB');
    // a full Fire TV buffer: no segment request or report for 2.5 minutes, yet every 30 s round pings both
    for (let i = 1; i <= 5; i++) {
      t = i * 30_000;
      await ka.tick();
    }
    expect(pings.filter((p) => p === 'tokA:ps1')).toHaveLength(5);
    expect(pings.filter((p) => p === 'tokB:ps2')).toHaveLength(5);
  });

  it('stops pinging a play once it stops, or once it has shown no sign of life for idleMs', async () => {
    let t = 0;
    const pings: string[] = [];
    ka = new TranscodeKeepAlive(async (_tok, id) => void pings.push(id), { now: () => t, idleMs: 60_000 });
    ka.track('stopped', 'x');
    ka.track('alive', 'x');
    ka.track('gone', 'x');
    ka.drop('stopped');
    t = 50_000;
    ka.touch('alive');
    t = 90_000;
    await ka.tick();
    expect(pings).toEqual(['alive']);
    expect(ka.has('gone')).toBe(false);
    expect(ka.size).toBe(1);
  });

  it('a failed ping does not stop the others', async () => {
    const pings: string[] = [];
    ka = new TranscodeKeepAlive(async (_tok, id) => {
      if (id === 'bad') throw new Error('Jellyfin down');
      pings.push(id);
    });
    ka.track('bad', 'x');
    ka.track('good', 'x');
    await ka.tick();
    expect(pings).toEqual(['good']);
  });

  it('touching an untracked play (direct play, live relay) does nothing', () => {
    ka = new TranscodeKeepAlive(async () => undefined);
    ka.touch('direct');
    expect(ka.has('direct')).toBe(false);
  });
});
