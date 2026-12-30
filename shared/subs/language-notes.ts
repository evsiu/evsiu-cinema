// What the Language menu says when a copy doesn't carry the viewer's own language, so a list without English is explained and a
// translated track is never taken for a real one. One place for the web player and the TV boxes' own player (web/src/native/handoff.ts).
import { langName } from '../lang-names';
import { variantLabel } from '../langvariant';
import { lang2, lang3 } from '../lang-codes';
import type { Track } from '../types';

export interface LanguageNotes {
  audio?: string;
  subtitles?: string;
}

const known = (l?: string) => !['und', 'mul', 'mis', 'zxx', 'qaa'].includes(lang3(l));
const name = (l: string) => variantLabel(l.toLowerCase()) ?? langName(lang2(l));

export function languageNotes(s: { audioTracks: Track[]; subtitleTracks: Track[]; live?: unknown }, yours: string): LanguageNotes {
  if (s.live || !yours || yours === 'orig' || yours === 'off') return {};
  const out: LanguageNotes = {};
  const mine = lang3(yours);
  // a track that doesn't say its language may well be the one: nothing is claimed then
  if (s.audioTracks.length && s.audioTracks.every((t) => known(t.language) && lang3(t.language) !== mine)) out.audio = `This copy has no ${name(yours)} audio.`;
  const real = s.subtitleTracks.filter((t) => !t.dup && !t.translated && !t.online && !/\b(forced|signs?|songs?|commentary)\b/i.test(t.label));
  if (real.some((t) => !known(t.language) || lang3(t.language) === mine)) return out;
  const made = s.subtitleTracks.find((t) => t.translated && lang3(t.language) === mine);
  const from = made && s.subtitleTracks.find((t) => t.index === made.translated!.from);
  const heard = s.subtitleTracks.find((t) => t.sound && lang3(t.language) === mine);
  if (from?.sound) out.subtitles = `This copy has no ${name(yours)} subtitles. They are translated from what is said, so expect mistakes.`;
  else if (heard) out.subtitles = `This copy has no ${name(yours)} subtitles. They are looked for online, or made from the sound with some mistakes.`;
  else if (from) out.subtitles = `This copy has no ${name(yours)} subtitles. They are translated from ${name(from.language)}.`;
  else if (s.subtitleTracks.some((t) => t.online && lang3(t.language) === mine)) out.subtitles = `This copy has no ${name(yours)} subtitles. Pick them to look for them online.`;
  else if (real.length) out.subtitles = `This copy has no ${name(yours)} subtitles.`;
  return out;
}
