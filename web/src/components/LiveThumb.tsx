// A server-made still / short animation of a live channel (server/src/live/livethumb.ts) for a tile on a device that cannot run a live decoder.
// Renders nothing until the picture is in hand, and nothing at all when the server has none (offline, no ffmpeg): the logo underneath stays.
import { useEffect, useState } from 'react';
import { useApp } from '../app/context';

/** an animation only where the person has not asked for less motion or data; otherwise one still */
export const thumbKindFor = (p: { reason?: string }): 'still' | 'anim' => (p.reason === 'reduced-motion' || p.reason === 'save-data' ? 'still' : 'anim');

export function LiveThumb({ name, kind }: { name: string; kind: 'still' | 'anim' }) {
  const { source } = useApp();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!source.liveThumb) return;
    let dead = false;
    let made: string | null = null;
    void source.liveThumb(name, kind).then((u) => {
      if (dead) return u && URL.revokeObjectURL(u);
      made = u;
      setUrl(u);
    });
    return () => {
      dead = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [source, name, kind]);
  if (!url) return null;
  return <img className="lps-thumb" src={url} alt="" draggable={false} onError={() => setUrl(null)} />;
}
