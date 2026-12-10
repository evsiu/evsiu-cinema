// Jellyfin's stereo fold-down (the iPhone's AAC 2.0, any other stereo-only client) must play at the same loudness as the BFF's own
// sidecar fold-down (audiohls.ts stereoFold: Lo/Ro, front 1, centre and surrounds -3 dB). Measured 9 Dec on the live NAS: with
// Jellyfin's DownMixAudioBoost 2 ("None" algorithm) a title played about 6 dB hotter than the same title anywhere else, with true
// peaks over full scale (clipping on loud scenes); Dave750 would be 3 dB quieter instead. "Ac4" is exactly Lo/Ro, so it is the one
// that matches. The setting drifted on the NAS once already (the installer sets it, nothing kept it), so the BFF re-checks it at
// start and puts it back when it differs. JELLYFIN_STEREO_DOWNMIX=keep leaves Jellyfin's own choice alone.

export const STEREO_DOWNMIX = { DownMixAudioBoost: 1, DownMixStereoAlgorithm: 'Ac4' } as const;

type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** the encoding settings with the stereo fold-down set right, or null when they already are */
export function downmixPatch(enc: Record<string, unknown>): Record<string, unknown> | null {
  if (enc.DownMixAudioBoost === STEREO_DOWNMIX.DownMixAudioBoost && enc.DownMixStereoAlgorithm === STEREO_DOWNMIX.DownMixStereoAlgorithm) return null;
  return { ...enc, ...STEREO_DOWNMIX };
}

/** read Jellyfin's encoding settings and fix the stereo fold-down if it differs; returns what happened (for the log) */
export async function ensureStereoDownmix(jfUrl: string, authHeader: string, fetchImpl: Fetch, env: NodeJS.ProcessEnv = process.env): Promise<'kept' | 'ok' | 'fixed'> {
  if (env.JELLYFIN_STEREO_DOWNMIX === 'keep') return 'kept';
  const h = { 'content-type': 'application/json', authorization: authHeader };
  const got = await fetchImpl(`${jfUrl}/System/Configuration/encoding`, { headers: h, signal: AbortSignal.timeout(10_000) });
  if (!got.ok) throw new Error(`Jellyfin encoding settings: HTTP ${got.status}`);
  const next = downmixPatch((await got.json()) as Record<string, unknown>);
  if (!next) return 'ok';
  const put = await fetchImpl(`${jfUrl}/System/Configuration/encoding`, { method: 'POST', headers: h, body: JSON.stringify(next), signal: AbortSignal.timeout(10_000) });
  if (!put.ok) throw new Error(`Jellyfin refused the encoding settings: HTTP ${put.status}`);
  return 'fixed';
}
