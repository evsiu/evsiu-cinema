// Jellyfin's stereo fold-down is kept at the app's own Lo/Ro level (server/src/playback/downmix.ts; measured on the NAS 9 Dec).
import { describe, expect, it } from 'vitest';
import { downmixPatch, ensureStereoDownmix } from '../../server/src/playback/downmix';

describe('Jellyfin stereo downmix', () => {
  it('leaves correct settings alone and fixes boost 2 / other algorithms, keeping every other field', () => {
    expect(downmixPatch({ DownMixAudioBoost: 1, DownMixStereoAlgorithm: 'Ac4', X: 1 })).toBeNull();
    expect(downmixPatch({ DownMixAudioBoost: 2, DownMixStereoAlgorithm: 'None', EnableTonemapping: true })).toEqual({ DownMixAudioBoost: 1, DownMixStereoAlgorithm: 'Ac4', EnableTonemapping: true });
    expect(downmixPatch({ DownMixAudioBoost: 1, DownMixStereoAlgorithm: 'Dave750' })?.DownMixStereoAlgorithm).toBe('Ac4');
  });
  it('reads, writes back only when needed, and can be told to keep Jellyfin\'s choice', async () => {
    const calls: { url: string; method?: string; body?: string }[] = [];
    let stored: Record<string, unknown> = { DownMixAudioBoost: 2, DownMixStereoAlgorithm: 'None', HardwareAccelerationType: 'qsv' };
    const f = async (url: string, init?: { method?: string; body?: string }) => {
      calls.push({ url, method: init?.method, body: init?.body });
      if (init?.method === 'POST') stored = JSON.parse(init.body!);
      return { ok: true, status: 200, json: async () => stored };
    };
    expect(await ensureStereoDownmix('http://jf', 'MediaBrowser Token="k"', f, {})).toBe('fixed');
    expect(stored).toEqual({ DownMixAudioBoost: 1, DownMixStereoAlgorithm: 'Ac4', HardwareAccelerationType: 'qsv' });
    expect(await ensureStereoDownmix('http://jf', 'x', f, {})).toBe('ok');
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(await ensureStereoDownmix('http://jf', 'x', f, { JELLYFIN_STEREO_DOWNMIX: 'keep' })).toBe('kept');
  });
  it('a refused read is an error, not a silent pass', async () => {
    await expect(ensureStereoDownmix('http://jf', 'x', async () => ({ ok: false, status: 401, json: async () => ({}) }), {})).rejects.toThrow('401');
  });
});
