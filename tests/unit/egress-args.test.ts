import { afterEach, describe, expect, it } from 'vitest';
import { ytdlpArgs } from '../../server/src/playback/previews';

describe('preview tools go out through the VPN proxy when one is configured', () => {
  const was = process.env.EGRESS_PROXY;
  afterEach(() => (was === undefined ? delete process.env.EGRESS_PROXY : (process.env.EGRESS_PROXY = was)));
  const c = { name: 'android', format: 'best' };
  it('adds --proxy to yt-dlp', () => {
    process.env.EGRESS_PROXY = 'http://192.168.1.20:8899';
    const a = ytdlpArgs('dQw4w9WgXcQ', c);
    expect(a[a.indexOf('--proxy') + 1]).toBe('http://192.168.1.20:8899');
  });
  it('adds nothing when unset or off', () => {
    delete process.env.EGRESS_PROXY;
    expect(ytdlpArgs('dQw4w9WgXcQ', c)).not.toContain('--proxy');
    process.env.EGRESS_PROXY = 'off';
    expect(ytdlpArgs('dQw4w9WgXcQ', c)).not.toContain('--proxy');
  });
});
