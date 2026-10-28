// A break of your own ads, laid over the player. `count` ads play one after the other (random picks from the ads folder);
// count 0 = keep going until the parent says `stop` (a live channel's own ad break: your ads stand in for it until it ends).
import { useEffect, useRef, useState } from 'react';
import type { AdInfo } from '../../../shared/types';
import { adClock, pickAds } from './ads';

let lastShown: string | undefined;

export function AdBreak({ ads, count, skippable, stop, onDone }: { ads: AdInfo[]; count: number; skippable: boolean; stop?: boolean; onDone: () => void }) {
  const [queue, setQueue] = useState<AdInfo[]>(() => pickAds(ads, count || 1, lastShown));
  const [i, setI] = useState(0);
  const [left, setLeft] = useState(0);
  const [ms, setMs] = useState(0);
  const [muted, setMuted] = useState(false);
  const v = useRef<HTMLVideoElement>(null);
  const done = useRef(false);
  const finish = () => { if (!done.current) { done.current = true; onDone(); } };
  const cur = queue[i];
  useEffect(() => { if (!cur) finish(); }, [cur]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (stop) finish(); }, [stop]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = v.current;
    if (!el || !cur) return;
    lastShown = cur.id;
    setMs(0);
    el.currentTime = 0;
    void el.play().catch(() => { el.muted = true; setMuted(true); void el.play().catch(() => next()); });
  }, [cur?.id, i]); // eslint-disable-line react-hooks/exhaustive-deps
  const next = () => {
    if (count === 0) { setQueue((q) => [...q, ...pickAds(ads, 1, q[q.length - 1]?.id)]); setI((x) => x + 1); return; }
    if (i + 1 >= queue.length) finish();
    else setI(i + 1);
  };
  const total = count || undefined;
  const canSkip = skippable && ms >= 5000;
  return (
    <div className="ad-break" data-testid="ad-break" onClick={(e) => e.stopPropagation()}>
      {cur && (
        <video
          key={cur.id + i}
          ref={v}
          className="ad-video"
          src={cur.url}
          playsInline
          autoPlay
          muted={muted}
          onTimeUpdate={(e) => { const t = e.currentTarget; setLeft(Math.max(0, (t.duration || 0) - t.currentTime)); setMs(t.currentTime * 1000); }}
          onEnded={next}
          onError={next}
          data-testid="ad-video"
        />
      )}
      <div className="ad-hud">
        <span className="ad-tag" data-testid="ad-counter">Ad{total ? ` ${i + 1} of ${total}` : ''} · {adClock(left)}</span>
        {muted && <button className="ad-btn" onClick={() => { const el = v.current; if (el) { el.muted = false; setMuted(false); } }}>Sound on</button>}
        {canSkip && <button className="ad-btn" autoFocus onClick={next} data-testid="ad-skip">Skip ad</button>}
      </div>
      <div className="ad-bar"><span style={{ width: `${v.current?.duration ? Math.min(100, (ms / 1000 / v.current.duration) * 100) : 0}%` }} /></div>
    </div>
  );
}
