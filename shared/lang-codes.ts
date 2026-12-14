// Language codes of tracks: ISO 639-2 ('eng') and the 2-letter codes Settings use ('en'). Kept apart from quality/audio.ts so the
// first page load doesn't carry the audio-track picking code. Every ISO 639-1 language is known (shared/lang-catalog.ts).
import { to2, to3 } from './lang-catalog';

/** ISO 639-2 language of a track, lower-case ('eng'); 'und' when unknown. */
export const lang3 = (l?: string) => {
  // a variant ('zh-yue', 'pt-BR') or a dialect tag ('yue', 'cmn', 'pob') counts as its language here; trackVariant tells them apart
  const x0 = (l ?? '').toLowerCase();
  const x = ({ yue: 'zh', cmn: 'zh', pob: 'pt' } as Record<string, string>)[x0] ?? (/^[a-z]{2,3}[-_][a-z0-9]{2,8}$/.test(x0) ? x0.split(/[-_]/)[0]! : x0);
  return to3(x) ?? (x || 'und');
};

/** the 2-letter code Settings / title preferences use for a track's language ('jpn' → 'ja'); the 3-letter code when there is no 2-letter one */
export const lang2 = (l?: string): string => {
  const three = lang3(l);
  return to2(three) ?? three;
};
