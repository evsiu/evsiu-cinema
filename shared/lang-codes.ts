// Language codes of tracks: ISO 639-2 ('eng') and the 2-letter codes Settings use ('en'). Kept apart from quality/audio.ts so the
// first page load doesn't carry the audio-track picking code.

/** ISO 639-2 language of a track, lower-case ('eng'); 'und' when unknown. */
export const lang3 = (l?: string) => {
  // a variant ('zh-yue', 'pt-BR') or a dialect tag ('yue', 'cmn', 'pob') counts as its language here; trackVariant tells them apart
  const x0 = (l ?? '').toLowerCase();
  const x = ({ yue: 'zh', cmn: 'zh', pob: 'pt' } as Record<string, string>)[x0] ?? (/^[a-z]{2,3}[-_][a-z0-9]{2,8}$/.test(x0) ? x0.split(/[-_]/)[0]! : x0);
  const two: Record<string, string> = { en: 'eng', es: 'spa', fr: 'fre', de: 'ger', it: 'ita', ja: 'jpn', ko: 'kor', zh: 'chi', pt: 'por', fra: 'fre', deu: 'ger', zho: 'chi' };
  return two[x] ?? (x || 'und');
};

/** the 2-letter code Settings / title preferences use for a track's language ('jpn' → 'ja'); the 3-letter code when there is no 2-letter one */
export const lang2 = (l?: string): string => {
  const three = lang3(l);
  const back: Record<string, string> = { eng: 'en', spa: 'es', fre: 'fr', ger: 'de', ita: 'it', jpn: 'ja', kor: 'ko', chi: 'zh', por: 'pt' };
  return back[three] ?? three;
};
