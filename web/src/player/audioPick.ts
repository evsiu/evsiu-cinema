// Which of a stream's audio renditions to start on: the preferred language first, then the most channels the device can decode
// (5.1 over stereo, Dolby Digital Plus over AC-3 over AAC), so a channel that offers surround plays in surround.
export interface AudioRendition { lang?: string; name?: string; channels?: string; audioCodec?: string; default?: boolean }

const codecRank = (c = ''): number => (/ec-3|eac3/i.test(c) ? 3 : /ac-3|ac3/i.test(c) ? 2 : /mp4a\.40\.(2|5|29)|aac/i.test(c) ? 1 : 0);
const chans = (c = ''): number => Number.parseInt(c, 10) || 2;

/** index of the rendition to use, or -1 when there is nothing to choose between */
export function bestAudio(tracks: readonly AudioRendition[], lang: string | undefined, canDecode: (codec: string) => boolean): number {
  if (tracks.length < 2) return -1;
  const want = (lang ?? '').slice(0, 2).toLowerCase();
  let best = -1;
  let bestKey = '';
  tracks.forEach((t, i) => {
    if (t.audioCodec && !canDecode(t.audioCodec)) return;
    const l = (t.lang ?? '').slice(0, 2).toLowerCase();
    const key = [want && l === want ? 1 : 0, Math.min(chans(t.channels), 8), codecRank(t.audioCodec), t.default ? 1 : 0].map((n) => String(n).padStart(2, '0')).join('');
    if (key > bestKey) { bestKey = key; best = i; }
  });
  return best;
}
