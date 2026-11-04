import { useState } from 'react';

/** a news thumbnail: nothing at all when there is no URL or the picture fails to load (a broken-image box is worse than no picture) */
export function NewsPic({ src, width, height, decoding }: { src?: string; width?: number; height?: number; decoding?: 'async' }) {
  const [bad, setBad] = useState(false);
  if (!src || !src.trim() || bad) return null;
  return <img src={src} alt="" loading="lazy" decoding={decoding} width={width} height={height} onError={() => setBad(true)} />;
}
