// The language choices in Settings and the title menu: each plain language followed by its variants. Audio is what is spoken
// (Mandarin, Cantonese); subtitles are written, so Chinese splits by script (Simplified, Traditional) instead.
import { BASE_LANGS, VARIANTS } from './langvariant';

const list = (skip: string[]): { code: string; label: string }[] =>
  BASE_LANGS.flatMap(([code, label]) => [
    { code, label },
    ...Object.keys(VARIANTS)
      .filter((v) => VARIANTS[v]!.base === code && !skip.includes(v))
      .map((v) => ({ code: v, label: VARIANTS[v]!.label })),
  ]);

export const LANGUAGES = list(['zh-hans', 'zh-hant']);
export const SUB_LANGUAGES = list(['zh-cmn', 'zh-yue']);
