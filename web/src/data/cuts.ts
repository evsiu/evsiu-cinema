// The version of a film the title page plays (components/CutPicker.tsx chooses it).
import type { TitleCut, TitleDetail } from '../../../shared/types';

/** the version in use: the one picked, else the one this profile is part-way through, else the film's own */
export function cutNow(t: Pick<TitleDetail, 'id' | 'cuts' | 'cut'>, picked: string | undefined): TitleCut | undefined {
  const { cuts } = t;
  if (!cuts || cuts.length < 2) return undefined;
  return cuts.find((c) => c.id === picked) ?? cuts.find((c) => c.id === t.cut) ?? cuts.find((c) => c.titleId === t.id) ?? cuts[0];
}

/** the film as Play sees it: another version has an id, a state, a length and a place of its own */
export function asCut(t: TitleDetail, c: TitleCut | undefined): TitleDetail {
  const film = t.cut ? { ...t, cut: undefined } : t;
  if (!c || c.titleId === t.id) return film;
  return { ...film, id: c.titleId, runtimeMin: c.runtimeMin, availability: c.availability ?? { state: 'ondemand' }, user: { ...t.user, progress: undefined, positionSec: undefined, played: undefined, ...c.user } };
}
