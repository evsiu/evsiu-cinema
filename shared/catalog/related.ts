// "You might also like": TMDB's recommendations and its similar list, merged and re-ranked. A recommendation list alone is
// one page in TMDB's own order (often sequels of the same franchise, or whatever is trending); this keeps what TMDB ranked
// high, then prefers titles that share the source's genres, are close in era, are well rated, and are on the NAS.
import type { TitleSummary } from '../types';

export interface RelatedSource {
  id: string;
  genres: string[];
  year?: number;
  kind: 'movie' | 'show';
}

export function rankRelated(src: RelatedSource, recs: TitleSummary[], similar: TitleSummary[], limit = 24): TitleSummary[] {
  const seen = new Map<string, { t: TitleSummary; pos: number; both: boolean }>();
  recs.forEach((t, i) => seen.set(t.id, { t, pos: i, both: false }));
  similar.forEach((t, i) => {
    const hit = seen.get(t.id);
    if (hit) hit.both = true;
    else seen.set(t.id, { t, pos: recs.length + i, both: false });
  });
  const want = new Set(src.genres);
  const scored = [...seen.values()]
    .filter(({ t }) => t.id !== src.id && t.poster && t.kind)
    .map(({ t, pos, both }) => {
      const shared = want.size ? t.genres.filter((g) => want.has(g)).length / want.size : 0;
      const rank = 1 / (1 + pos / 6); // TMDB's own order still counts
      const era = src.year && t.year ? Math.max(0, 1 - Math.abs(src.year - t.year) / 40) : 0.5;
      const quality = Math.min(1, (t.score ?? 6) / 10);
      const sameKind = t.kind === src.kind ? 0.15 : 0;
      const onNas = t.availability.state === 'ready' || t.availability.state === 'partial' ? 0.2 : 0;
      return { t, s: rank * 1.2 + shared * 1.4 + era * 0.4 + quality * 0.8 + sameKind + onNas + (both ? 0.5 : 0) };
    })
    .sort((a, b) => b.s - a.s);
  // not a wall of one franchise: at most 3 titles sharing a leading title word
  const lead = (title: string) => title.toLowerCase().replace(/^(the|a|an) /, '').split(/[\s:–-]/)[0] ?? '';
  const per = new Map<string, number>();
  const out: TitleSummary[] = [];
  for (const { t } of scored) {
    const k = lead(t.title);
    const n = per.get(k) ?? 0;
    if (k.length > 2 && n >= 3) continue;
    per.set(k, n + 1);
    out.push(t);
    if (out.length >= limit) break;
  }
  return out;
}
