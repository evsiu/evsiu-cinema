// The loader colour rule (decided 9 Dec): the swarm takes the title's own hue, vivid, lifted only as far as it must to clear 3:1 against
// what is behind it (a paused frame's bright end, or black / the darkened backdrop). Used by the player's loaders and the Preparing screen.
import { useEffect, useMemo, useState } from 'react';
import type { TitleDetail } from '../../../shared/types';
import { artRaw, sizedUrl } from '../components/art';
import { analysisFor, cachedAnalysis } from './artPalette';
import { titleColourArt } from './titleHue';
import { contentPalette, type ArtAnalysis, type Behind } from './loaderPalette';

export function useTitleLoaderPalette(title: Pick<TitleDetail, 'backdrop' | 'poster'> | null | undefined, behind: Behind | null): string[] {
  const raw = artRaw(titleColourArt(title));
  const artUrl = raw ? sizedUrl(raw, 96) : undefined;
  const [art, setArt] = useState<ArtAnalysis | null>(() => cachedAnalysis(artUrl));
  useEffect(() => {
    if (!artUrl) return;
    let live = true;
    void analysisFor(artUrl).then((a) => live && a && setArt(a));
    return () => {
      live = false;
    };
  }, [artUrl]);
  return useMemo(() => contentPalette(art, behind), [art, behind]);
}
