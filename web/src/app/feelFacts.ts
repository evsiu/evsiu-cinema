// What the last play was made of (codec, size, converted or not), for the timings the app takes of itself (app/feel.ts). Apart from
// feel.ts because the first load includes this one. No titles, no ids.
import type { PlaybackSession } from '../../../shared/types';
import type { FeelFile } from '../../../shared/feel';

type Asked = { at: number; askMs: number; file: FeelFile };
let last: Asked | null = null;

export function notePlay(s: PlaybackSession, askedAt: number): void {
  if (s.preview || (s.ephemeral && !s.live)) return; // trailers and banner previews are not plays
  const at = performance.now();
  const a = s.audioTracks?.find((t) => t.index === s.audioIndex)?.codec ?? s.source?.audio?.codec;
  last = {
    at,
    askMs: Math.round(at - askedAt),
    file: {
      live: !!s.live, protocol: s.protocol, decision: s.qualityPath?.decision, quality: s.quality, codec: s.source?.video?.codec, width: s.source?.video?.width, range: s.source?.video?.range,
      mbps: s.bitrateMbps, audio: a, audioOut: s.audioOut && `${s.audioOut.codec} ${s.audioOut.channels}`, burned: s.burnedInSubtitles, local: s.warm?.local,
    },
  };
}

export const lastPlay = (): Asked | null => last;
