// The live play-location overlay inside the live player: a small corner scene of where the game's latest shots / goals / balls in
// play happened, for a channel the server confidently linked to ONE live game (shared/venue-link.ts). Everything goes through the
// same accuracy gate as the game page (LiveVenue -> venueGate); a failed gate, a sport with no surface, spoiler-free mode, or the
// profile's overlay mode 'off' renders nothing. It never takes input (pointer-events none) and fades out whenever the player's
// controls are showing (.vp.show), so it can never cover them. Not mounted during ads (the player does not render it then).
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { LiveVenue } from '../components/VenueScene';
import { LivePitches } from '../components/PitchZone';
import { venueWanted } from '../../../shared/venue-wanted';
import { DEFAULT_SPORTS_VIEW } from '../../../shared/types';
import type { GameDetail } from '../../../shared/sports';
import '../styles/venue.css';

/** how often the game's feed is re-read; under the gate's 45 s staleness limit (the server keeps a live summary 6 s: shared/sports.ts LIVE_TTL_MS) */
export const POLL_MS = 20_000;

export function PlayerVenue({ game, now }: { game: { league: string; id: string; until: string }; now?: number }) {
  const { source, settings } = useApp();
  const prefs = settings.sportsView ?? DEFAULT_SPORTS_VIEW;
  const spoilerFree = !!settings.spoilerFree;
  const [data, setData] = useState<{ d: GameDetail; at: number } | undefined>(undefined);
  const [clock, setClock] = useState(() => now ?? Date.now());
  const alive = useRef(true);
  const wanted = venueWanted(game, prefs, spoilerFree, now ?? clock);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    if (!wanted) { setData(undefined); return; }
    let stop = false;
    const pull = () => {
      source.getGameDetail(game.league, game.id).then((d) => { if (!stop && alive.current) setData({ d, at: Date.now() }); }).catch(() => undefined);
    };
    pull();
    const t = setInterval(pull, POLL_MS);
    return () => { stop = true; clearInterval(t); };
  }, [wanted, source, game.league, game.id]);
  useEffect(() => {
    if (now !== undefined || !wanted) return;
    const t = setInterval(() => setClock(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [wanted, now]);
  // the link was made for one programme: past its end it no longer says what is on screen
  if (!wanted || !data) return null;
  return (
    <div className="vp-venue" data-testid="player-venue" aria-hidden="true">
      <LiveVenue detail={data.d} league={game.league} gameId={game.id} fetchedAt={data.at} spoilerFree={spoilerFree} prefs={prefs} variant="overlay" now={now} />
      <LivePitches detail={data.d} league={game.league} gameId={game.id} fetchedAt={data.at} spoilerFree={spoilerFree} prefs={prefs} variant="overlay" now={now} />
    </div>
  );
}
