// "Watch replay" on a finished game (Dec 2026): the first press asks the server to find the full game and make it ready (Sportarr, see
// server/src/sports/replay.ts); the chip follows it (Finding… → Getting it ready…) and opens the player once it can play. Shown only when
// replays are set up for this league and profile (the server answers "unavailable" otherwise). No time estimates, no download wording.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../app/context';
import { Focusable } from '../nav/spatial';
import { Icon } from '../components/Icon';
import { WorkBar } from '../components/WorkBar';
import type { ReplayRequest, ReplayState } from '../../../shared/replay';

// short: the server notices each step within about a second, so the player opens as soon as the game can play
const POLL_MS = 1500;

export function WatchReplay({ req, className = '' }: { req: ReplayRequest; className?: string }) {
  const { source, toast } = useApp();
  const nav = useNavigate();
  const [st, setSt] = useState<ReplayState | null>(null);
  // the press that started it: open the player when it turns ready (not when a page is merely revisited)
  const asked = useRef(false);
  const key = `${req.league}:${req.id}`;

  useEffect(() => {
    let live = true;
    asked.current = false;
    setSt(null);
    void source.getReplay(req.league, req.id).then((s) => {
      if (!live) return;
      setSt(s);
      // look for the game now (search only, nothing is fetched) so a press goes straight to getting it ready
      if (s.state === 'idle') void source.requestReplay({ ...req, ahead: true }).catch(() => undefined);
    }, () => live && setSt({ state: 'unavailable' }));
    return () => { live = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const busy = st?.state === 'finding' || st?.state === 'fetching';
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => {
      void source.getReplay(req.league, req.id).then((s) => {
        setSt(s);
        if (s.state === 'ready' && asked.current) {
          asked.current = false;
          nav(`/play/${encodeURIComponent(s.titleId)}?event=1`);
        } else if (s.state === 'none' && asked.current) {
          asked.current = false;
          toast('No full replay of this game is out there yet', 'info');
        }
      }, () => undefined);
    }, POLL_MS);
    return () => clearInterval(t);
  }, [busy, key]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!st || st.state === 'unavailable') return null;
  const press = async () => {
    if (st.state === 'ready') return nav(`/play/${encodeURIComponent(st.titleId)}?event=1`);
    if (busy) return;
    asked.current = true;
    try {
      const s = await source.requestReplay(req);
      setSt(s);
      if (s.state === 'ready') { asked.current = false; nav(`/play/${encodeURIComponent(s.titleId)}?event=1`); }
      else if (s.state === 'none') { asked.current = false; toast('No full replay of this game is out there yet', 'info'); }
    } catch (e) {
      asked.current = false;
      toast(e instanceof Error ? e.message : 'Couldn’t start the replay', 'err');
    }
  };
  const text = st.state === 'finding' ? 'Finding the game…' : st.state === 'fetching' ? 'Getting it ready…' : st.state === 'none' ? 'Try the replay again' : 'Watch replay';
  const chip = (
    <Focusable className={`chip sm gp-replay${busy ? ' busy' : ''} ${className}`.trim()} onEnter={() => void press()} testId="game-replay" label={busy ? text : 'Watch the full game'} extraProps={{ 'aria-busy': busy ? 'true' : undefined }}>
      <Icon name="play" size={16} /> {text}
    </Focusable>
  );
  if (!busy) return chip;
  // where the fetch is: finding the game, looking for copies, getting it, adding it to Sports (no time estimate, no percentages it can't measure)
  const step = 'step' in st && st.step ? { step: st.step, steps: st.steps ?? 1, label: text.replace(/…$/, '') } : undefined;
  return (
    <span className="gp-replay-wrap">
      {chip}
      <WorkBar progress={step} label={text.replace(/…$/, '')} testId="game-replay-bar" />
    </span>
  );
}
