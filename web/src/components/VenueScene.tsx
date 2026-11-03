// VenueScene: the court / rink / field as a tilted surface with the latest located events pinging on it. Presentation only: it draws
// what shared/venue.ts's venueGate lets through and nothing else (a failed gate renders nothing at all, never a guess).
// Fire TV safe: transform / opacity animation only, no backdrop blur on the TV, no aspect-ratio / :is / :has.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { GameDetail, ShotPoint, SportSide } from '../../../shared/sports';
import { EVENT_MS, newEventIds, overlayMode, venueGate, visibleEvents, type VenueVerdict } from '../../../shared/venue';
import { DEFAULT_SPORTS_VIEW, type SportsViewPrefs } from '../../../shared/types';
import { Court, Diamond, Rink, venueDot, venuePos, venueViewBox } from './venueSurfaces';

export interface VenueSceneProps {
  kind: 'hockey' | 'basketball' | 'baseball';
  /** events to draw, already through the gate */
  events: ShotPoint[];
  /** ids to ping (fresh this tick) */
  fresh?: string[];
  away: SportSide;
  home: SportSide;
  tilt?: boolean;
}

/** pure drawing of the surface + events */
export function VenueScene({ kind, events, fresh = [], away, home, tilt = true }: VenueSceneProps) {
  const dot = venueDot(kind);
  const col = (p: ShotPoint) => (p.side === 'away' ? away.color : home.color) ?? (p.side === 'away' ? '6fb1ff' : 'ffb347');
  const isFresh = new Set(fresh);
  return (
    <div className={`vn-scene ${kind}${tilt ? ' tilt' : ''}`} data-testid="venue-scene">
      <svg viewBox={venueViewBox(kind)} preserveAspectRatio="xMidYMid meet" role="img" aria-label={`${kind === 'baseball' ? 'Field' : kind === 'hockey' ? 'Rink' : 'Half court'} with the latest ${events.length} located plays`}>
        {kind === 'baseball' ? <Diamond /> : kind === 'hockey' ? <Rink /> : <Court />}
        {events.map((p) => {
          const { x, y } = venuePos(kind, p);
          const c = `#${col(p).replace(/^#/, '')}`;
          const r = dot * (p.result === 'hr' ? 1.5 : 1.15);
          return (
            <g key={p.id} data-testid="venue-dot" className={isFresh.has(p.id) ? 'vn-new' : undefined}>
              {isFresh.has(p.id) && <circle className="vn-ping" cx={x} cy={y} r={r} fill="none" stroke={c} strokeWidth={0.5} />}
              {p.made ? <circle cx={x} cy={y} r={r} fill={c} stroke="#fff" strokeWidth={0.35} /> : <path d={`M ${x - dot * 0.7} ${y - dot * 0.7} l ${dot * 1.4} ${dot * 1.4} m 0 ${-dot * 1.4} l ${-dot * 1.4} ${dot * 1.4}`} stroke={c} strokeWidth={0.45} opacity={0.8} fill="none" />}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/**
 * The gated overlay. `detail` is the game page's (already refreshed) data and `fetchedAt` when it arrived. Renders nothing unless the
 * gate passes and, in 'events' mode, something happened in the last EVENT_MS. variant 'overlay' floats in the chosen corner; 'panel' sits inline.
 */
export function LiveVenue({ detail, league, gameId, fetchedAt, spoilerFree, prefs = DEFAULT_SPORTS_VIEW, variant = 'panel', now: nowProp }: {
  detail: GameDetail | undefined; league: string; gameId: string; fetchedAt: number; spoilerFree: boolean; prefs?: SportsViewPrefs; variant?: 'overlay' | 'panel'; now?: number;
}) {
  const mode = overlayMode(prefs, league);
  const [tick, setTick] = useState(() => nowProp ?? Date.now());
  const seen = useRef<Set<string> | undefined>(undefined);
  const first = useRef(new Map<string, number>());
  const [fresh, setFresh] = useState<string[]>([]);
  const verdict: VenueVerdict = useMemo(
    () => venueGate({ detail, league, gameId, mode, spoilerFree, now: nowProp ?? tick, fetchedAt }),
    [detail, league, gameId, mode, spoilerFree, nowProp, tick, fetchedAt],
  );
  const ok = verdict.ok ? verdict : undefined;
  useEffect(() => {
    if (!ok) { seen.current = undefined; return; }
    const ids = newEventIds(seen.current, ok.points);
    const t = Date.now();
    for (const id of ids) first.current.set(id, t);
    seen.current = new Set(ok.points.map((p) => p.id));
    if (ids.length) setFresh(ids);
  }, [ok]);
  // one light timer: ages the freshness window and the stale check (nothing runs while the gate is closed)
  useEffect(() => {
    if (nowProp !== undefined || !ok) return;
    const t = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ok, nowProp]);
  useEffect(() => {
    if (!fresh.length) return;
    const t = setTimeout(() => setFresh([]), EVENT_MS);
    return () => clearTimeout(t);
  }, [fresh]);
  if (!ok || !detail?.game.sides) return null;
  // the inline panel keeps a trail; only the floating overlay is event-driven
  const shown = variant === 'panel' && mode === 'events' ? 'pinned' : mode;
  const events = visibleEvents(shown, ok.points, first.current, nowProp ?? tick);
  if (events.length === 0) return null;
  const [away, home] = detail.game.sides;
  return (
    <section className={`vn vn-${variant} vn-${prefs.corner} vn-${prefs.size}`} data-testid="live-venue" aria-label="Live play locations">
      <VenueScene kind={ok.kind} events={events} fresh={fresh} away={away} home={home} />
      <p className="vn-cap"><b>{away.short}</b> {away.score ?? ''} – {home.score ?? ''} <b>{home.short}</b><i>Located plays only</i></p>
    </section>
  );
}
