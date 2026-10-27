// Apple TV parity pages (code-split): Multiview, phone-as-remote, Collections.
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { multiviewMax } from '../../../shared/quality/caps';
import type { ImageRef, PlaybackSession, RemoteCommand, RemoteDevice } from '../../../shared/types';
import { load, save } from '../data/store';
import { useApp, useData } from '../app/context';
import { TitleGrid } from '../components/cards';
import { Icon } from '../components/Icon';
import { Art, EmptyState, ErrorNote, Spinner } from '../components/ui';
import { attachStream } from '../player/hls';
import { multiviewIdFor } from '../../../shared/live/guide';
import { matchesAll, PageFind } from '../components/PageFind';
import { Focusable, FocusSection, useBackHandler, useInitialFocus } from '../nav/spatial';

/**
 * Up to 4 games at once; audio follows the selected tile. Samsung TVs: the S95 has two hardware decoders but a
 * web app isn't guaranteed both, so the TV starts with ONE decoded tile (the selected one) and the others as stills
 * refreshed every 10 s, and upgrades to two live tiles only after a runtime check proves two videos can play at once.
 */
export function MultiviewPage() {
  const { source } = useApp();
  const nav = useNavigate();
  const [qs] = useSearchParams();
  const cls = source.caps().cls;
  const max = multiviewMax(cls);
  const ids = (qs.get('ids') ?? '').split(',').filter(Boolean).slice(0, max);
  // one entry per tile: its session, or why it can't play (shown on that tile — never a silent blank)
  const [tiles, setTiles] = useState<MvTile[]>([]);
  const [art, setArt] = useState<Record<string, ImageRef>>({});
  const [sel, setSel] = useState(0);
  const [decoders, setDecoders] = useState<number>(() => (cls === 'tizen' ? Number(load<number>('mv.decoders', 1)) || 1 : max));
  const [tick, setTick] = useState(0);
  const [retry, setRetry] = useState(0);
  useInitialFocus(tiles.length ? 'MV-0' : null, [tiles.length > 0]);
  useBackHandler(() => nav(-1));

  useEffect(() => {
    let alive = true;
    const started: PlaybackSession[] = [];
    void Promise.all(
      ids.map((id) =>
        source.startPlayback(id, {}).then(
          (s): MvTile => {
            started.push(s);
            return { s };
          },
          (e: Error): MvTile => ({ error: e.message || 'Can’t play this one right now' }),
        ),
      ),
    ).then((t) => {
      if (alive) setTiles(t);
      // left before the games started: end them now (frees the screens, closes Jellyfin's live streams)
      else for (const s of started) void source.reportPlayback(s, 0, 'stop').catch(() => undefined);
    });
    // stills per tile: the event's art, keyed by the id the tile plays (a live game's channel, a recording)
    void source
      .getSports()
      .then((evs) => {
        if (!alive) return;
        const m: Record<string, ImageRef> = {};
        for (const e of evs) {
          const id = multiviewIdFor(e);
          if (id && !m[id]) m[id] = e.art;
          m[e.id] ??= e.art;
        }
        setArt(m);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [qs.get('ids'), retry]); // eslint-disable-line react-hooks/exhaustive-deps

  // every session ends when Multiview closes (or its set changes): the stop closes live streams and frees the screens
  useEffect(() => {
    const sessions = tiles.map((t) => t.s).filter((s): s is PlaybackSession => !!s);
    if (!sessions.length) return;
    const stop = () => {
      for (const s of sessions) void source.reportPlayback(s, 0, 'stop').catch(() => undefined);
    };
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, [tiles, source]);

  // stills refresh every 10 s
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 10_000);
    return () => clearInterval(t);
  }, []);

  const sessions = tiles.map((t) => t.s ?? null);
  // Tizen: prove two simultaneous decodes before using them
  useEffect(() => {
    if (cls !== 'tizen' || decoders >= 2 || sessions.filter(Boolean).length < 2) return;
    let stop = false;
    void checkTwoDecoders(sessions.filter(Boolean).slice(0, 2).map((s) => s!)).then((ok) => {
      if (stop || !ok) return;
      save('mv.decoders', 2);
      setDecoders(2);
    });
    return () => void (stop = true);
  }, [cls, tiles]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ids.length)
    return (
      <div className="page">
        <EmptyState title="No games picked" body="Choose two or more live games in Sports or the Live guide to watch them side by side." primary={{ label: 'Open Live TV', onEnter: () => nav('/live'), testId: 'mv-open-live' }} testId="mv-empty" />
      </div>
    );
  if (!tiles.length) return <Spinner label="Starting games" />;
  if (tiles.every((t) => t.error))
    return (
      <div className="page">
        <EmptyState title="None of these games can play right now" body={tiles[0].error} primary={{ label: 'Try again', onEnter: () => (setTiles([]), setRetry((x) => x + 1)), testId: 'mv-retry' }} testId="mv-all-failed" />
      </div>
    );
  // which tiles decode video: the selected one first, then the next ones up to the decoder budget
  const live = new Set<number>([sel, ...sessions.map((_, i) => i).filter((i) => i !== sel)].slice(0, decoders));
  return (
    <div className={`multiview mv-${tiles.length}`} data-testid="multiview" data-max={max} data-decoders={decoders}>
      <FocusSection focusKey="MV" className="mv-grid" row>
        {tiles.map((tile, i) => {
          const s = tile.s;
          return (
            <Focusable
              key={ids[i]}
              as="div"
              focusKey={`MV-${i}`}
              className={`mv-tile${sel === i ? ' selected' : ''}`}
              onFocused={() => setSel(i)}
              onEnter={() => s && nav(`/play/${encodeURIComponent(ids[i])}?${s.live ? 'channel' : 'event'}=1`)}
              testId={`mv-tile-${i}`}
              selected={sel === i}
              label={`${s?.title ?? 'Unavailable'}${sel === i ? ', audio on' : ''}`}
            >
              {!s ? (
                <p className="empty" data-testid={`mv-error-${i}`} role="status">
                  {tile.error}
                </p>
              ) : live.has(i) ? (
                <MvVideo session={s} muted={sel !== i} />
              ) : (
                <span className="mv-still" data-testid="mv-still" data-tick={tick}>
                  {art[ids[i]] && <Art image={art[ids[i]]} className="mv-video" w={960} />}
                  <span className="mv-still-note">Still · select to watch</span>
                </span>
              )}
              <span className="mv-label">
                {sel === i && <Icon name="audio" size={16} />} {s?.title}
              </span>
            </Focusable>
          );
        })}
      </FocusSection>
      {ids.length < (qs.get('ids') ?? '').split(',').filter(Boolean).length && (
        <p className="mv-note muted" data-testid="mv-limit">
          This device can decode {max} streams at once; showing the first {max}.
        </p>
      )}
    </div>
  );
}

interface MvTile {
  s?: PlaybackSession;
  error?: string;
}

/** a tile's video: the same stream attach as the player (hls.js where HLS isn't native), its own error on the tile */
function MvVideo({ session, muted }: { session: PlaybackSession; muted: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (ref.current) ref.current.muted = muted;
  }, [muted]);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    setFailed(null);
    const onError = () => setFailed('This stream stopped. Select the tile to open it full screen.');
    v.addEventListener('error', onError);
    const detach = attachStream(v, session.url, session.protocol, {
      onFatal: () => setFailed('This stream stopped. Select the tile to open it full screen.'),
      onLoadError: () => setFailed('This stream can’t play in Multiview here.'),
    });
    void v.play().catch(() => undefined);
    return () => {
      v.removeEventListener('error', onError);
      detach();
      v.removeAttribute('src');
      v.load();
    };
  }, [session]);
  return (
    <>
      <video ref={ref} className="mv-video" autoPlay muted={muted} playsInline loop data-testid="mv-video" />
      {failed && (
        <p className="empty mv-tile-error" role="status" data-testid="mv-video-error">
          {failed}
        </p>
      )}
    </>
  );
}

/** Play two muted videos for up to 4 s; true if both advance (two decoders available to the web engine). */
async function checkTwoDecoders(sessions: PlaybackSession[]): Promise<boolean> {
  const detach: (() => void)[] = [];
  const vids = sessions.map((s) => {
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    detach.push(attachStream(v, s.url, s.protocol));
    v.style.cssText = 'position:fixed;width:2px;height:2px;opacity:0;pointer-events:none';
    document.body.appendChild(v);
    return v;
  });
  try {
    await Promise.all(vids.map((v) => v.play().catch(() => undefined)));
    const t0 = Date.now();
    while (Date.now() - t0 < 4000) {
      if (vids.every((v) => v.currentTime > 0.8 && !v.error)) return true;
      await new Promise((r) => setTimeout(r, 200));
    }
    return false;
  } finally {
    for (const d of detach) d();
    for (const v of vids) {
      v.pause();
      v.removeAttribute('src');
      v.load();
      v.remove();
    }
  }
}

/** Phone-as-remote and handoff: Jellyfin remote session commands (Sessions/{id}/Playing/{command}). */
export function RemotePage() {
  const { source, toast } = useApp();
  const { data, error, reload } = useData(() => source.remoteDevices(), []);
  const [dev, setDev] = useState<RemoteDevice | null>(null);
  useInitialFocus(data?.length ? 'RM-dev-0' : null, [!!data]);
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Spinner />;
  const others = data.filter((d) => !d.isSelf);
  const send = async (c: RemoteCommand, seek?: number) => {
    if (!dev) return;
    try {
      await source.remoteCommand(dev.id, c, seek);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const btn = (c: RemoteCommand, icon: string, label: string) => (
    <Focusable className="remote-btn" onEnter={() => send(c)} testId={`remote-cmd-${c}`} label={label}>
      <Icon name={icon} size={28} />
    </Focusable>
  );
  return (
    <div className="page remote-page" data-testid="remote-page">
      <h1 className="page-title">Remote</h1>
      <p className="muted page-sub">Control another evsiu Cinema or Jellyfin player signed in to your server, or hand playback to it.</p>
      <FocusSection focusKey="RM-devs" className="remote-devs" row>
        {others.map((d, i) => (
          <Focusable key={d.id} focusKey={`RM-dev-${i}`} className={`chip${dev?.id === d.id ? ' on' : ''}`} selected={dev?.id === d.id} onEnter={() => setDev(d)} testId={`remote-dev-${d.id}`} disabled={!d.supportsRemoteControl}>
            <Icon name="remote" size={16} /> {d.name}
            {d.lossless && <small> · lossless audio</small>}
          </Focusable>
        ))}
        {!others.length && <p className="empty">No other players are signed in.</p>}
      </FocusSection>
      {dev && (
        <section className="remote-pad glass" data-testid="remote-pad">
          <p className="mono">{dev.nowPlaying ? `Now playing: ${dev.nowPlaying}` : 'Idle'}</p>
          <FocusSection focusKey="RM-pad" className="remote-row" row>
            {btn('Rewind', 'back10', 'Rewind')}
            {btn('PlayPause', 'play', 'Play or pause')}
            {btn('FastForward', 'fwd10', 'Fast forward')}
            {btn('NextTrack', 'next', 'Next')}
            {btn('Stop', 'close', 'Stop')}
          </FocusSection>
        </section>
      )}
    </div>
  );
}

export function CollectionPage() {
  const { id } = useParams();
  const { source } = useApp();
  const { data, error, reload } = useData(() => source.getCollection(id!), [id]);
  const [find, setFind] = useState('');
  useInitialFocus(data?.items.length ? 'COL-0' : null, [!!data]);
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Spinner />;
  return (
    <div className="page collection-page" data-testid="collection-page">
      <div className="collection-hero">
        <Art image={data.backdrop} className="collection-bg" w={1280} />
        <div className="collection-meta">
          <span className="kicker">Collection</span>
          <h1 className="page-title">{data.name}</h1>
          <p className="muted">{data.overview}</p>
        </div>
      </div>
      {data.items.length > 8 && <PageFind value={find} onChange={setFind} placeholder="Find in this collection" focusKey="COL-FIND" testId="collection-find" />}
      <TitleGrid items={data.items.filter((t) => matchesAll(find, `${t.title} ${t.year || ''}`))} focusPrefix="COL" />
    </div>
  );
}
