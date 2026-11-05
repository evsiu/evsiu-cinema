// Sports → Watch (round 22, rail redesign): live / coming up / recorded now live on the time rail (components/SportsTimeline,
// shown above both views of the hub); this view keeps the replays & fixtures from the Sportarr library.
// A channel counts as sports by its category, its name or what it is airing (shared/sports.ts isSportsChannel); nothing here
// is stored: the guide, DVR and library are the same sources the Live and Home pages read.
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../app/context';
import { Art, AvailabilityMark } from '../components/ui';
import { SlideRow } from '../components/SlideRow';
import { Focusable, FocusSection } from '../nav/spatial';
import { LiveBeam } from '../fx/Libs';
import { isSportsChannel, isSportsRecording } from '../../../shared/sports';
import { sportsEventAction } from '../../../shared/live/guide';
import type { LiveChannel, RecordingsData, SportsEvent } from '../../../shared/types';
import '../styles/sports.css';

const time = (iso: string) => new Date(iso).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });

export function useSportsWatch(guide: LiveChannel[] | undefined, rec: RecordingsData | undefined, events: SportsEvent[] | undefined) {
  return useMemo(() => {
    const now = Date.now();
    const chans = (guide ?? []).filter((c) => isSportsChannel(c, now));
    const group = new Map((guide ?? []).map((c) => [c.id, isSportsChannel(c, now)]));
    const onNow = chans.map((c) => {
      const p = c.programs.find((x) => Date.parse(x.start) <= now && Date.parse(x.end) > now);
      return { c, p, ev: (events ?? []).find((e) => e.status === 'live' && e.channel?.id === c.id) };
    }).sort((a, b) => Number(!!b.p?.isSports) - Number(!!a.p?.isSports) || Number(!!b.c.favorite) - Number(!!a.c.favorite));
    const soon = chans
      .flatMap((c) => c.programs.filter((p) => Date.parse(p.start) > now && Date.parse(p.start) < now + 12 * 3600_000).map((p) => ({ c, p })))
      .sort((a, b) => Date.parse(a.p.start) - Date.parse(b.p.start))
      .slice(0, 30);
    const recordings = (rec?.recordings ?? []).filter((r) => isSportsRecording(r, group.get(r.channelId)));
    const timers = (rec?.scheduled ?? []).filter((t) => isSportsRecording(t, group.get(t.channelId)));
    const shown = new Set(onNow.map((x) => x.c.id));
    const library = (events ?? []).filter((e) => !(e.status === 'live' && e.channel && shown.has(e.channel.id)));
    return { onNow, soon, recordings, timers, library, empty: !onNow.length && !soon.length && !recordings.length && !timers.length && !(events ?? []).length };
  }, [guide, rec, events]);
}

export function SportsWatch({ guide, rec, events }: { guide?: LiveChannel[]; rec?: RecordingsData; events?: SportsEvent[] }) {
  const { settings } = useApp();
  const nav = useNavigate();
  const { toast } = useApp();
  const w = useSportsWatch(guide, rec, events);
  const open = (e: SportsEvent) => {
    const a = sportsEventAction(e);
    if (a.kind === 'channel') nav(`/play/${encodeURIComponent(a.channelId)}?channel=1`);
    else if (a.kind === 'play') nav(`/play/${encodeURIComponent(a.titleId)}?event=1`);
    else toast(a.message, 'info');
  };
  const [all, setAll] = useState(false);
  const LIM = 8;
  const shown = all ? w.library : w.library.slice(0, LIM);
  if (w.empty)
    return (
      <p className="empty sw-empty" data-testid="sw-empty">
        Nothing sports-related is on your channels, recorded or in your library right now. Add channels under Live TV, or schedule a recording from the guide, and it will appear here.
      </p>
    );
  if (!w.library.length) return <div className="sw" data-testid="sports-watch" />;
  let n = 0;
  return (
    <div className="sw" data-testid="sports-watch">
      <FocusSection focusKey="SW-lib" className="row" row testId="sw-lib">
        <div className="row-head">
          <h2 className="row-title">Replays &amp; fixtures</h2>
          {w.library.length > LIM && (
            <Focusable as="div" focusKey="SW-more-lib" className="chip sm sw-more" onEnter={() => setAll((v) => !v)} testId="sw-more-lib">
              {all ? 'Show fewer' : `See all ${w.library.length}`}
            </Focusable>
          )}
        </div>
        <SlideRow><div className="row-track">
          {shown.map((e) => (
            <Focusable key={e.id} as="div" focusKey={`SW-${n++}`} className="card land-card event-card sw-card" onEnter={() => open(e)} testId={`event-${e.id}`}>
              <div className="card-art land">
                <Art image={e.art} />
                <div className="land-scrim" />
                {e.status === 'live' && <LiveBeam><span className="live-pill">LIVE</span></LiveBeam>}
              </div>
              <div className="card-meta">
                <span className="card-caption">{e.league} · {time(e.startsAt)}</span>
                <span className="card-title">{e.title}</span>
                {e.channel && <span className={`card-caption live-link${e.channel.live ? ' on' : ''}`} data-testid={`event-channel-${e.id}`}>{e.channel.live ? '● Live on' : 'Airs on'} {e.channel.number} · {e.channel.name}</span>}
                {e.score && <span className={`card-caption score${settings.spoilerFree ? ' hidden' : ''}`} data-testid={`score-${e.id}`}>{settings.spoilerFree ? 'Score hidden' : e.score}</span>}
                <AvailabilityMark a={e.availability} compact />
              </div>
            </Focusable>
          ))}
        </div></SlideRow>
      </FocusSection>
    </div>
  );
}
