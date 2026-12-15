// Live channel playback: the channel banner (number, name, now / next; no programme progress bar, it is live), Watch live (while behind
// it), Start from beginning (inside what the server keeps: server/src/live/rewind.ts, or the programme's recording), Record, and channel
// up / down (Tizen ChannelUp/Down, PageUp/PageDown, +/−). The seek bar itself is the player's own (Player.tsx), as for a film.
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { LiveChannel, LiveInfo } from '../../../shared/types';
import { aheadSchedule, neighbourNames } from '../../../shared/live/warm';
import { useApp } from '../app/context';
import { useChannelFav } from '../components/useChannelFav';
import { Icon } from '../components/Icon';
import { Art } from '../components/ui';
import { Focusable, FocusSection } from '../nav/spatial';
import { fmtDate } from '../../../shared/date-format';
import { orderByNumber } from '../../../shared/live/channelOrder';
import { liveLineup } from './lineup';

export { forgetLineup, liveLineup } from './lineup';

const hhmm = (iso?: string) => (iso ? fmtDate(iso, { hour: 'numeric', minute: '2-digit' }) : '');

export function isChannelKey(e: KeyboardEvent): -1 | 1 | 0 {
  if (e.key === 'ChannelUp' || e.keyCode === 427 || e.key === 'PageUp' || e.key === '+') return -1;
  if (e.key === 'ChannelDown' || e.keyCode === 428 || e.key === 'PageDown' || e.key === '-') return 1;
  return 0;
}

export function LiveBar({ live, onZap, inline = false, onWatchLive, onStartOver }: {
  live: LiveInfo;
  onZap: (dir: -1 | 1) => void;
  inline?: boolean;
  /** behind the live edge: back to it (absent = at live) */
  onWatchLive?: () => void;
  /** the programme's start is inside what is kept: go there (absent = only the recording, if any, can start it over) */
  onStartOver?: () => void;
}) {
  const { source, toast, bump } = useApp();
  const nav = useNavigate();
  const [recording, setRecording] = useState(!!live.now?.timerId);
  const [timerId, setTimerId] = useState<string | undefined>(live.now?.timerId);
  const [busy, setBusy] = useState(false);
  const p = live.now;
  // the show on screen changed (a programme boundary, or rewound into the one before): Record is about that one
  useEffect(() => {
    setRecording(!!p?.timerId);
    setTimerId(p?.timerId);
  }, [p?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // the channel's star, here too: favourite (or un-favourite) the channel you are watching (14 Dec 2026, Edison)
  const fav = useChannelFav(live.channelId, live.name, live.favorite);
  return (
    <div className={inline ? 'live-bar live-inline' : 'live-bar glass glass-dark'} data-testid="live-bar">
      <div className="live-chan">
        <span className="live-num mono">{live.number}</span>
        {live.logo ? (
          <span className="live-logo" title={live.name}>
            <Art image={live.logo} alt={live.name} w={240} />
          </span>
        ) : (
          <span className="live-name">{live.name}</span>
        )}
        <span className="live-pill">LIVE</span>
      </div>
      {p && (
        <div className="live-now">
          <span className="live-title" data-testid="live-now">
            {p.title}
          </span>
          <span className="live-time mono">
            {hhmm(p.start)} – {hhmm(p.end)}
          </span>
        </div>
      )}
      {live.next && (
        <div className="live-next muted">
          Next {hhmm(live.next.start)} · {live.next.title}
        </div>
      )}
      <FocusSection focusKey="LIVE-ACT" className="live-actions" row>
        <Focusable className="vp-btn" label="Channel up" onEnter={() => onZap(-1)} testId="live-chup">
          <Icon name="chevronDown" size={18} />
        </Focusable>
        <Focusable className="vp-btn" label="Channel down" onEnter={() => onZap(1)} testId="live-chdown">
          <Icon name="chevronDown" size={18} />
        </Focusable>
        <Focusable
          focusKey="LIVE-FAV"
          className={`vp-btn live-fav${fav.on ? ' on' : ''}`}
          label={fav.on ? `Remove ${live.name || 'this channel'} from favorites` : `Add ${live.name || 'this channel'} to favorites`}
          onEnter={fav.toggle}
          testId="live-fav"
        >
          <span className="live-fav-star" aria-hidden="true">{fav.on ? '★' : '☆'}</span>
        </Focusable>
        {onWatchLive && (
          <Focusable className="btn btn-pill live-watchlive" onEnter={onWatchLive} testId="live-watchlive" label="Watch live">
            <span className="live-dot" aria-hidden="true" /> Watch live
          </Focusable>
        )}
        {(live.startOverId || onStartOver) && (
          <Focusable
            className="btn btn-pill"
            // the programme's recording starts it exactly (and in full quality) when there is one; else the kept window does
            onEnter={() => (live.startOverId ? nav(`/play/${encodeURIComponent(live.startOverId)}?restart=1`, { replace: true }) : onStartOver?.())}
            testId="live-startover"
            label="Start from beginning"
          >
            <Icon name="restart" size={16} /> Start from beginning
          </Focusable>
        )}
        {p && (
          <Focusable
            className={`btn btn-pill${recording ? ' on' : ''}`}
            testId="live-record"
            label={recording ? 'Stop recording' : 'Record'}
            onEnter={async () => {
              if (busy) return;
              setBusy(true);
              try {
                if (recording) {
                  // stop: cancelling the timer ends the recording and keeps what was taped so far
                  const t = timerId ?? (await source.getRecordings()).scheduled.find((x) => x.programId === p.id)?.id;
                  if (!t) throw new Error('Couldn’t find this recording to stop');
                  await source.cancelRecording(t);
                  setRecording(false);
                  setTimerId(undefined);
                  toast(`Stopped recording ${p.title}`, 'ok');
                  bump(); // Recordings and the guide's rec dots must not show the cached state
                } else {
                  const t = await source.record(p.id);
                  setRecording(true);
                  setTimerId((t as { id?: string }).id);
                  toast(`Recording ${p.title}`, 'ok');
                  bump(); // Recordings and the guide's rec dots must not show the cached state
                }
              } catch (e) {
                toast((e as Error).message, 'err');
              } finally {
                setBusy(false);
              }
            }}
          >
            <span className="rec-dot" aria-hidden="true" /> {recording ? 'Stop recording' : 'Record'}
          </Focusable>
        )}
      </FocusSection>
    </div>
  );
}

/** channel up / down for a live session */
export function useZap(live: LiveInfo | undefined): (dir: -1 | 1) => void {
  const { source } = useApp();
  const nav = useNavigate();
  const [list, setList] = useState<LiveChannel[]>([]);
  useEffect(() => {
    // in the guide's order (by channel number), so channel up / down goes to the row above / below
    if (live) void liveLineup(() => source.getLiveGuide({ hours: 3 })).then((l) => setList(orderByNumber(l)));
  }, [live, source]);
  // the neighbours of the playing channel are resolved ahead (shared/live/warm.ts): a channel up / down press then finds them in RAM
  useEffect(() => {
    if (!live || list.length < 2 || !source.warmChannel) return;
    const timers = aheadSchedule(neighbourNames(list, live.channelId)).map(([ms, name]) => setTimeout(() => { if (document.visibilityState !== 'hidden') source.warmChannel?.(name, false, true); }, ms));
    return () => timers.forEach(clearTimeout);
  }, [live, list, source]);
  return useMemo(
    () => (dir: -1 | 1) => {
      if (!live || !list.length) return;
      const i = list.findIndex((c) => c.id === live.channelId);
      // a channel not in the list (filtered out): Up goes to the first, Down to the last, not one off
      const next = i < 0 ? list[dir > 0 ? 0 : list.length - 1] : list[(i + dir + list.length) % list.length];
      if (next) nav(`/play/${encodeURIComponent(next.id)}?channel=1`, { replace: true });
    },
    [live, list, nav],
  );
}
