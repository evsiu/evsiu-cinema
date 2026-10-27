// Sports → Watch (round 22): everything sports you can put on right now, in four shelves — what is live on your channels,
// what starts soon (with a Record button), your recordings and timers, and replays / fixtures from the Sportarr library.
// A channel counts as sports by its category, its name or what it is airing (shared/sports.ts isSportsChannel); nothing here
// is stored: the guide, DVR and library are the same sources the Live and Home pages read.
import { LivePreviewStrip } from '../components/LivePreviewStrip';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../app/context';
import { proc } from '../art/procedural';
import { Art, AvailabilityMark } from '../components/ui';
import { Focusable, FocusSection } from '../nav/spatial';
import { isSportsChannel, isSportsRecording } from '../../../shared/sports';
import { sportsEventAction } from '../../../shared/live/guide';
import type { LiveChannel, LiveProgram, RecordingsData, SportsEvent } from '../../../shared/types';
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

function progressOf(p?: LiveProgram): number {
  if (!p) return 0;
  const a = Date.parse(p.start);
  const b = Date.parse(p.end);
  return Math.max(0, Math.min(1, (Date.now() - a) / Math.max(1, b - a)));
}

export function SportsWatch({ guide, rec, events, reload }: { guide?: LiveChannel[]; rec?: RecordingsData; events?: SportsEvent[]; reload: () => void }) {
  const { source, settings, toast } = useApp();
  const nav = useNavigate();
  const w = useSportsWatch(guide, rec, events);
  const open = (e: SportsEvent) => {
    const a = sportsEventAction(e);
    if (a.kind === 'channel') nav(`/play/${encodeURIComponent(a.channelId)}?channel=1`);
    else if (a.kind === 'play') nav(`/play/${encodeURIComponent(a.titleId)}?event=1`);
    else toast(a.message, 'info');
  };
  const record = (p: LiveProgram) =>
    void source
      .record(p.id)
      .then(() => (toast(`Recording “${p.title}”`), reload()))
      .catch((e: Error) => toast(`Couldn’t schedule that — ${e.message || 'try again'}`, 'err'));
  let n = 0;
  // each shelf shows a first screenful; "See all N" opens the rest (the tab used to list every sports channel at once)
  const [open_, setOpen] = useState<Record<string, boolean>>({});
  const LIM = { live: 10, soon: 8, rec: 8, lib: 8 } as const;
  const cut = <T,>(list: T[], k: keyof typeof LIM): T[] => (open_[k] ? list : list.slice(0, LIM[k]));
  const more = (k: keyof typeof LIM, total: number) =>
    total > LIM[k] ? (
      <Focusable as="div" focusKey={`SW-more-${k}`} className="chip sm sw-more" onEnter={() => setOpen((o) => ({ ...o, [k]: !o[k] }))} testId={`sw-more-${k}`}>
        {open_[k] ? 'Show fewer' : `See all ${total}`}
      </Focusable>
    ) : null;
  if (w.empty)
    return (
      <p className="empty sw-empty" data-testid="sw-empty">
        Nothing sports-related is on your channels, recorded or in your library right now. Add channels under Live TV, or schedule a recording from the guide, and it will appear here.
      </p>
    );
  return (
    <div className="sw" data-testid="sports-watch">
      {w.onNow.length > 0 && <LivePreviewStrip channels={w.onNow.map((x) => x.c)} starredOnly={false} heading="games on now" />}
      {w.onNow.length > 0 && (
        <FocusSection focusKey="SW-live" className="row" row testId="sw-live">
          <div className="row-head"><h2 className="row-title">On now <span className="sw-count">{w.onNow.length}</span></h2>{more('live', w.onNow.length)}</div>
          <div className="row-track">
            {cut(w.onNow, 'live').map(({ c, p, ev }) => (
              <Focusable key={c.id} as="div" focusKey={`SW-${n++}`} className="card land-card sw-card" onEnter={() => nav(`/play/${encodeURIComponent(c.id)}?channel=1`)} testId={ev ? `event-${ev.id}` : `sw-ch-${c.id}`} label={`${c.name}, ${ev?.title ?? p?.title ?? 'live'}`}>
                <div className="card-art land">
                  <Art image={c.logo ?? proc(c.logoSeed, c.name, 'logo')} w={320} />
                  <div className="land-scrim" />
                  <span className="live-pill">LIVE</span>
                  {p && <span className="sw-bar"><i style={{ width: `${progressOf(p) * 100}%` }} /></span>}
                </div>
                <div className="card-meta">
                  <span className="card-caption">{c.number} · {c.name}</span>
                  <span className="card-title">{ev?.title ?? p?.title ?? 'Live'}</span>
                  {ev && <span className="card-caption">{ev.league}</span>}
                  {p?.episode && <span className="card-caption">{p.episode}</span>}
                </div>
              </Focusable>
            ))}
          </div>
        </FocusSection>
      )}
      {w.soon.length > 0 && (
        <FocusSection focusKey="SW-soon" className="row" row testId="sw-soon">
          <div className="row-head"><h2 className="row-title">Coming up</h2>{more('soon', w.soon.length)}</div>
          <div className="row-track">
            {cut(w.soon, 'soon').map(({ c, p }) => (
              <Focusable key={`${c.id}:${p.id}`} as="div" focusKey={`SW-${n++}`} className="card land-card sw-card" onEnter={() => nav(`/play/${encodeURIComponent(c.id)}?channel=1`)} testId={`sw-soon-${p.id}`} label={`${p.title}, ${time(p.start)} on ${c.name}`}>
                <div className="card-art land">
                  <Art image={c.logo ?? proc(c.logoSeed, c.name, 'logo')} w={320} />
                  <div className="land-scrim" />
                </div>
                <div className="card-meta">
                  <span className="card-caption">{time(p.start)} · {c.name}</span>
                  <span className="card-title">{p.title}</span>
                  <button type="button" tabIndex={-1} className="chip sm sw-rec" onClick={(e) => { e.stopPropagation(); record(p); }} data-testid={`sw-record-${p.id}`}>
                    <span className="rec-dot" /> Record
                  </button>
                </div>
              </Focusable>
            ))}
          </div>
        </FocusSection>
      )}
      {(w.recordings.length > 0 || w.timers.length > 0) && (
        <FocusSection focusKey="SW-rec" className="row" row testId="sw-rec">
          <div className="row-head"><h2 className="row-title">Recordings</h2>{more('rec', w.recordings.length + w.timers.length)}</div>
          <div className="row-track">
            {cut(w.recordings, 'rec').map((r) => (
              <Focusable key={r.id} as="div" focusKey={`SW-${n++}`} className="card land-card sw-card" onEnter={() => nav(`/play/${encodeURIComponent(r.id)}?restart=1`)} testId={`sw-recording-${r.id}`} label={`${r.title}, recording`}>
                <div className="card-art land">
                  <Art image={r.image ?? proc(r.id, r.title, 'backdrop')} w={320} />
                  <div className="land-scrim" />
                  {r.status === 'recording' && <span className="live-pill rec">REC</span>}
                  {!!r.progress && r.progress > 0 && <span className="sw-bar"><i style={{ width: `${Math.min(100, r.progress * 100)}%` }} /></span>}
                </div>
                <div className="card-meta">
                  <span className="card-caption">{time(r.start)} · {r.channelName}</span>
                  <span className="card-title">{r.title}</span>
                  {r.episode && <span className="card-caption">{r.episode}</span>}
                </div>
              </Focusable>
            ))}
            {(open_.rec ? w.timers : w.timers.slice(0, Math.max(0, LIM.rec - w.recordings.length))).map((t) => (
              <Focusable key={t.id} as="div" focusKey={`SW-${n++}`} className="card land-card sw-card sw-timer" onEnter={() => toast(`Scheduled: ${t.title}, ${time(t.start)} on ${t.channelName}`, 'info')} testId={`sw-timer-${t.id}`} label={`${t.title}, scheduled`}>
                <div className="card-art land">
                  <Art image={proc(t.id, t.title, 'backdrop')} w={320} />
                  <div className="land-scrim" />
                  <span className="live-pill rec">{t.status === 'conflict' ? 'CONFLICT' : 'SCHEDULED'}</span>
                </div>
                <div className="card-meta">
                  <span className="card-caption">{time(t.start)} · {t.channelName}</span>
                  <span className="card-title">{t.title}</span>
                </div>
              </Focusable>
            ))}
          </div>
        </FocusSection>
      )}
      {w.library.length > 0 && (
        <FocusSection focusKey="SW-lib" className="row" row testId="sw-lib">
          <div className="row-head"><h2 className="row-title">Replays &amp; fixtures</h2>{more('lib', w.library.length)}</div>
          <div className="row-track">
            {cut(w.library, 'lib').map((e) => (
              <Focusable key={e.id} as="div" focusKey={`SW-${n++}`} className="card land-card event-card sw-card" onEnter={() => open(e)} testId={`event-${e.id}`}>
                <div className="card-art land">
                  <Art image={e.art} />
                  <div className="land-scrim" />
                  {e.status === 'live' && <span className="live-pill">LIVE</span>}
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
          </div>
        </FocusSection>
      )}
    </div>
  );
}
