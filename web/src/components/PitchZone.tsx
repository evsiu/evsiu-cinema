// MLB pitch overlay: where each pitch of the at-bat in progress crossed the plate, numbered, coloured by result, with the last pitch's
// type and speed. Draws only what shared/pitch.ts's pitchGate lets through (any failed check renders nothing). Fire TV safe: transform /
// opacity animation only, no aspect-ratio / :is / :has, no backdrop blur.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { GameDetail, PitchPoint } from '../../../shared/sports';
import { countLine, pitchGate, pitchLine, visiblePitches, ZONE } from '../../../shared/pitch';
import { EVENT_MS, newEventIds, overlayMode } from '../../../shared/venue';
import { useSvgUnit } from './useSvgUnit';
import { DEFAULT_SPORTS_VIEW, type SportsViewPrefs } from '../../../shared/types';

const COLOR: Record<PitchPoint['result'], string> = { ball: '#7fb6ff', strike: '#ff6b61', foul: '#ffc247', inplay: '#ffffff', other: '#ffffff' };
const WORD: Record<PitchPoint['result'], string> = { ball: 'ball', strike: 'strike', foul: 'foul', inplay: 'in play', other: 'other' };
const VIEW = { x: 20, y: 100, w: 220, h: 180 };

/** pure drawing */
export function PitchScene({ points, fresh = [] }: { points: PitchPoint[]; fresh?: string[] }) {
  const svg = useSvgUnit<SVGSVGElement>();
  const isFresh = new Set(fresh);
  const last = points[points.length - 1];
  return (
    <div className="vn-scene pitch" data-testid="pitch-scene">
      <svg ref={svg.ref} viewBox={`${VIEW.x} ${VIEW.y} ${VIEW.w} ${VIEW.h}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label={`Pitch locations, ${countLine(points)}, last pitch ${last ? WORD[last.result] : ''} ${pitchLine(last)}`.trim()}>
        <rect x={ZONE.x1} y={ZONE.y1} width={ZONE.x2 - ZONE.x1} height={ZONE.y2 - ZONE.y1} fill="rgba(255,255,255,.06)" stroke="#fff" strokeOpacity={0.55} strokeWidth={1} strokeDasharray="4 3" />
        {points.map((p) => (
          <g key={p.id} data-testid="pitch-dot" className={isFresh.has(p.id) ? 'vn-new' : undefined}>
            {isFresh.has(p.id) && <circle className="vn-ping" cx={p.x} cy={p.y} r={8} fill="none" stroke={COLOR[p.result]} strokeWidth={1.5} />}
            <circle cx={p.x} cy={p.y} r={8} fill={COLOR[p.result]} fillOpacity={p.result === 'ball' ? 0.35 : 0.9} stroke={COLOR[p.result]} strokeWidth={1.5} />
            <text x={p.x} y={p.y + 3.2} textAnchor="middle" className="pz-n" fontWeight={700} fill={p.result === 'inplay' ? '#111' : '#fff'}>{p.n}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}

/** the other vertical corner, so this card never sits on the spray-chart overlay's corner */
const flip: Record<SportsViewPrefs['corner'], SportsViewPrefs['corner']> = { tr: 'br', br: 'tr', tl: 'bl', bl: 'tl' };

export function LivePitches({ detail, league, gameId, fetchedAt, spoilerFree, prefs = DEFAULT_SPORTS_VIEW, variant = 'panel', now: nowProp }: {
  detail: GameDetail | undefined; league: string; gameId: string; fetchedAt: number; spoilerFree: boolean; prefs?: SportsViewPrefs; variant?: 'overlay' | 'panel'; now?: number;
}) {
  const mode = overlayMode(prefs, league);
  const [tick, setTick] = useState(() => nowProp ?? Date.now());
  const seen = useRef<Set<string> | undefined>(undefined);
  const seenBat = useRef<string | undefined>(undefined);
  const first = useRef(new Map<string, number>());
  const [fresh, setFresh] = useState<string[]>([]);
  const verdict = useMemo(() => pitchGate({ detail, league, gameId, mode, spoilerFree, now: nowProp ?? tick, fetchedAt }), [detail, league, gameId, mode, spoilerFree, nowProp, tick, fetchedAt]);
  const ok = verdict.ok ? verdict : undefined;
  useEffect(() => {
    if (!ok) { seen.current = undefined; return; }
    // a new batter starts a new look: nothing flashes on arrival
    if (seenBat.current !== ok.atBatId) { seen.current = undefined; seenBat.current = ok.atBatId; }
    const ids = newEventIds(seen.current, ok.points);
    const t = Date.now();
    for (const id of ids) first.current.set(id, t);
    seen.current = new Set(ok.points.map((p) => p.id));
    if (ids.length) setFresh(ids);
  }, [ok]);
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
  const shown = variant === 'panel' && mode === 'events' ? 'pinned' : mode;
  const pts = visiblePitches(shown, ok.points, first.current, nowProp ?? tick);
  if (pts.length === 0) return null;
  const last = pts[pts.length - 1];
  const corner = variant === 'overlay' ? flip[prefs.corner] : prefs.corner;
  return (
    <section className={`vn vn-pitch vn-${variant} vn-${corner} vn-${prefs.size}`} data-testid="live-pitches" aria-label="Pitch locations, current at-bat">
      <PitchScene points={pts} fresh={fresh} />
      <p className="vn-cap"><b>{countLine(pts)}</b><span>{pitchLine(last)}</span><i>Approximate zone</i></p>
    </section>
  );
}
