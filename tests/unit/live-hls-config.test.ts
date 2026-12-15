import { describe, expect, it } from 'vitest';
import { knownLinkMbps, LAN_ESTIMATE_BPS, liveHlsConfig, progressiveOffForEncrypted, startEstimateBps } from '../../web/src/player/liveStart';

describe('live hls.js start settings', () => {
  it('knows nothing -> the LAN: the best rendition the LAN carries', () => {
    expect(knownLinkMbps({})).toBeUndefined();
    expect(startEstimateBps(undefined)).toBe(LAN_ESTIMATE_BPS);
    expect(startEstimateBps(null)).toBe(LAN_ESTIMATE_BPS);
    expect(startEstimateBps(0)).toBe(LAN_ESTIMATE_BPS);
    expect(startEstimateBps(Number.NaN)).toBe(LAN_ESTIMATE_BPS);
  });
  it('a known thin line is started on a rendition that fits it (85 %), a fast line never goes above the LAN estimate, nothing below 1 Mbit/s', () => {
    expect(startEstimateBps(4)).toBe(3_400_000);
    expect(startEstimateBps(8)).toBe(6_800_000);
    expect(startEstimateBps(500)).toBe(LAN_ESTIMATE_BPS);
    expect(startEstimateBps(0.5)).toBe(1_000_000);
  });
  it('the slowest signal wins; the engine\'s downlink of 10 (its ceiling) means fast, not 10', () => {
    expect(knownLinkMbps({ sampled: 40, downlink: 10 })).toBe(40);
    expect(knownLinkMbps({ sampled: 40, downlink: 10, capMbps: 8 })).toBe(8);
    expect(knownLinkMbps({ sampled: null, downlink: 3.5, capMbps: 8 })).toBe(3.5);
    expect(knownLinkMbps({ sampled: 2, downlink: 9 })).toBe(2);
    expect(knownLinkMbps({ downlink: 10 })).toBeUndefined();
  });
  it('on the home network (no cap) the engine downlink is ignored: Edge said 1.5 on a 10 Gbit/s LAN', () => {
    expect(knownLinkMbps({ downlink: 1.5 })).toBeUndefined();
    expect(knownLinkMbps({ sampled: 40, downlink: 1.5 })).toBe(40);
  });
  it('keeps the settings that make a channel stable and starts the picture from the first bytes', () => {
    const c = liveHlsConfig({}) as Record<string, unknown>;
    expect(c.progressive).toBe(true);
    expect(c.liveSyncDurationCount).toBe(5);
    expect(c.liveMaxLatencyDurationCount).toBe(Infinity); // the bar rewinds: no snap back to live (15 Dec 2026)
    expect(c.maxBufferLength).toBe(40);
    expect(c.fragLoadingTimeOut).toBe(25_000);
    expect(c.capLevelToPlayerSize).toBe(false);
    expect(c.abrEwmaDefaultEstimate).toBe(LAN_ESTIMATE_BPS);
    expect('startLevel' in c).toBe(false); // the best rendition is allowed from the first segment: no permanent cap, no forced low start
  });
  it('a slow-starting channel starts low (as before); a known thin line lowers the start estimate', () => {
    expect((liveHlsConfig({ safeStart: true }) as Record<string, unknown>).startLevel).toBe(0);
    expect((liveHlsConfig({ linkMbps: 4 }) as Record<string, unknown>).abrEwmaDefaultEstimate).toBe(3_400_000);
  });
});

describe('progressiveOffForEncrypted', () => {
  const EV = { KEY_LOADING: 'k', LEVEL_LOADED: 'l', AUDIO_TRACK_LOADED: 'a' };
  const fake = () => {
    const fns = new Map<string, ((e: string, d: object) => void)[]>();
    const h = { config: { progressive: true }, on: (e: string, f: (e: string, d: object) => void) => void fns.set(e, [...(fns.get(e) ?? []), f]) };
    const fire = (e: string, d: object = {}) => fns.get(e)?.forEach((f) => f(e, d));
    return { h, fire };
  };
  it('a key fetch turns progressive off for the rest of the play', () => {
    const { h, fire } = fake();
    progressiveOffForEncrypted(h, EV);
    fire('k', { frag: { encrypted: true } });
    expect(h.config.progressive).toBe(false);
  });
  it('a picture or sound playlist that lists encrypted segments turns it off; a clear one leaves it on', () => {
    for (const ev of ['l', 'a']) {
      const { h, fire } = fake();
      progressiveOffForEncrypted(h, EV);
      fire(ev, { details: { encryptedFragments: [] } });
      expect(h.config.progressive).toBe(true);
      fire(ev, { details: { encryptedFragments: [{}] } });
      expect(h.config.progressive).toBe(false);
    }
  });
});
