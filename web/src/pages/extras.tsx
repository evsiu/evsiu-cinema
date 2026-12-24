// Apple TV parity pages (code-split): Multiview, phone-as-remote, Collections.
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { multiviewMax, multiviewStart } from '../../../shared/quality/caps';
import type { ImageRef, PlaybackSession, RemoteCommand, RemoteDevice } from '../../../shared/types';
import { load, save } from '../data/store';
import { useApp, useData } from '../app/context';
import { TitleGrid } from '../components/cards';
import { Icon } from '../components/Icon';
import { Art, EmptyState, ErrorNote, Spinner } from '../components/ui';
import { attachStream } from '../player/hls';
import { useWakeLock } from '../player/mediaSession';
import { multiviewIdFor } from '../../../shared/live/guide';
import { FindBand } from '../components/FindBand';
import { matchesAll } from '../components/PageFind';
import { Focusable, FocusSection, useBackHandler, useInitialFocus } from '../nav/spatial';
import { usePageState } from '../nav/restore';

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
  const max = multiviewMax(source.caps());
  const ids = [...new Set((qs.get('ids') ?? '').split(',').filter(Boolean))].slice(0, max);
  // one entry per tile: its session, or why it can't play (shown on that tile — never a silent blank)
  const [tiles, setTiles] = useState<MvTile[]>([]);
  const [art, setArt] = useState<Record<string, ImageRef>>({});
  const [sel, setSel] = useState(0);
  // Multiview audio: only the selected tile is heard, at a modest default (several live streams are loud at 100%)
  const [vol, setVolState] = useState<number>(() => {
    try { const v = Number(localStorage.getItem('mv.volume')); return Number.isFinite(v) && localStorage.getItem('mv.volume') !== null ? Math.min(1, Math.max(0, v)) : 0.3; } catch { return 0.3; }
  });
  const [mute, setMute] = useState(false);
  // 'one': only the selected tile is heard; 'all': every tile whose speaker is on is heard (each at its own level)
  const [mode, setMode] = useState<'one' | 'all'>(() => {
    try { return localStorage.getItem('mv.mode') === 'all' ? 'all' : 'one'; } catch { return 'one'; }
  });
  const [tileOn, setTileOn] = useState<boolean[]>([true, true, true, true]);
  const [tvol, setTvol] = useState<number[]>([1, 1, 1, 1]);
  const pickMode = (m: 'one' | 'all') => {
    setMode(m);
    try { localStorage.setItem('mv.mode', m); } catch { /* private mode */ }
  };
  const listen = (i: number) => {
    if (mode === 'one') setSel(i);
    else setTileOn((a) => a.map((x, k) => (k === i ? !x : x)));
    setMute(false);
  };
  const heard = (i: number) => !mute && (mode === 'one' ? sel === i : !!tileOn[i]);
  const setVol = (v: number) => {
    const c = Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
    setVolState(c);
    if (c > 0) setMute(false);
    try { localStorage.setItem('mv.volume', String(c)); } catch { /* private mode */ }
  };
  const [decoders, setDecoders] = useState<number>(() => (cls === 'tizen' ? Number(load<number>('mv.decoders', 1)) || 1 : multiviewStart(source.caps())));
  const [tick, setTick] = useState(0);
  const [retry, setRetry] = useState(0);
  useInitialFocus(tiles.length ? 'MV-0' : null, [tiles.length > 0]);
  useBackHandler(() => nav(-1));
  // an iPad / phone dims and locks while a page only shows video it doesn't count as playing
  useWakeLock(tiles.some((t) => !!t.s));
  // keys: 1–4 listen to that tile, M mutes
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement | null)?.tagName === 'INPUT') return;
      if (/^[1-4]$/.test(e.key) && tiles[Number(e.key) - 1]?.s) listen(Number(e.key) - 1);
      else if (e.key === 'm' || e.key === 'M') setMute((m) => !m);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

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
        <EmptyState title="No games picked" body="Choose two or more live games in Sports or the Live guide to watch them side by side." primary={{ label: 'Open Live TV', onEnter: () => nav('/live'), testId: 'mv-open-live' }} testId="mv-empty" scene="multiview" />
      </div>
    );
  if (!tiles.length) return <Spinner label="Starting games" />;
  if (tiles.every((t) => t.error))
    return (
      <div className="page">
        <EmptyState title="None of these games can play right now" body={tiles[0].error} primary={{ label: 'Try again', onEnter: () => (setTiles([]), setRetry((x) => x + 1)), testId: 'mv-retry' }} testId="mv-all-failed" scene="error" />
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
              label={`${s?.title ?? 'Unavailable'}${heard(i) ? ', audio on' : ''}`}
            >
              {!s ? (
                <p className="empty" data-testid={`mv-error-${i}`} role="status">
                  {tile.error}
                </p>
              ) : live.has(i) ? (
                <MvVideo session={s} muted={!heard(i)} volume={vol * (tvol[i] ?? 1)} />
              ) : (
                <span className="mv-still" data-testid="mv-still" data-tick={tick}>
                  {art[ids[i]] && <Art image={art[ids[i]]} className="mv-video" w={960} />}
                  <span className="mv-still-note">Still · select to watch</span>
                </span>
              )}
              <span className="mv-label">
                {heard(i) && <Icon name="audio" size={16} />} {s?.title}
              </span>
              {s && (
                <span className="mv-tilectl" onClick={(e) => e.stopPropagation()}>
                  <button type="button" tabIndex={-1} className={`mv-spk${heard(i) ? ' on' : ''}`} aria-pressed={heard(i)} aria-label={heard(i) ? `Mute ${s.title}` : `Listen to ${s.title}`} data-testid={`mv-listen-${i}`} onClick={() => listen(i)}>
                    <Icon name="audio" size={18} />
                  </button>
                  <input type="range" min={0} max={100} value={Math.round((tvol[i] ?? 1) * 100)} onChange={(e) => setTvol((a) => a.map((x, k) => (k === i ? Number(e.target.value) / 100 : x)))} aria-label={`${s.title} volume`} className="mv-tvol" data-testid={`mv-tvol-${i}`} />
                </span>
              )}
            </Focusable>
          );
        })}
      </FocusSection>
      <FocusSection focusKey="MV-AUDIO" className="mv-audio glass glass-dark" row testId="mv-audio">
        <Focusable className="vp-btn" label="Close Multiview" onEnter={() => nav(-1)} testId="mv-close">
          <Icon name="back" size={18} />
        </Focusable>
        <Focusable className="vp-btn" label={mute ? 'Unmute' : 'Mute all'} onEnter={() => setMute((m) => !m)} testId="mv-mute" selected={mute}>
          <Icon name="audio" size={18} />
        </Focusable>
        <Focusable className="vp-btn" label="Volume down" onEnter={() => setVol(vol - 0.1)} testId="mv-vol-down">
          <span aria-hidden="true">−</span>
        </Focusable>
        <input type="range" min={0} max={100} value={mute ? 0 : Math.round(vol * 100)} onChange={(e) => setVol(Number(e.target.value) / 100)} aria-label="Master volume" className="mv-vol" data-testid="mv-vol" />
        <Focusable className="vp-btn" label="Volume up" onEnter={() => setVol(vol + 0.1)} testId="mv-vol-up">
          <span aria-hidden="true">+</span>
        </Focusable>
        <span className="mv-sep" aria-hidden="true" />
        {(['one', 'all'] as const).map((m) => (
          <Focusable key={m} className={`mv-mode${mode === m ? ' on' : ''}`} onEnter={() => pickMode(m)} testId={`mv-mode-${m}`} selected={mode === m} label={m === 'one' ? 'Hear one tile at a time' : 'Hear every tile'}>
            {m === 'one' ? 'One at a time' : 'All audio'}
          </Focusable>
        ))}
        <span className="mv-sep" aria-hidden="true" />
        {tiles.map((t, i) => (t.s ? (
          <Focusable key={ids[i]} className={`mv-num${heard(i) ? ' on' : ''}`} onEnter={() => listen(i)} testId={`mv-num-${i}`} selected={heard(i)} label={`${heard(i) ? 'Mute' : 'Listen to'} ${t.s.title}`}>
            {i + 1}
          </Focusable>
        ) : null))}
        <span className="mv-audio-for mono" aria-live="polite">{mute ? 'Muted' : `${Math.round(vol * 100)}%`}</span>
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

/**
 * a tile's video: the same stream attach as the player (hls.js where HLS isn't native), its own error on the tile.
 * Every tile STARTS muted (autoplay with sound is refused on iPad / Safari / Chrome and left the selected tile frozen),
 * and the person's audio choice is applied once it is playing; a refused unmute falls back to muted and keeps playing.
 */
function MvVideo({ session, muted, volume }: { session: PlaybackSession; muted: boolean; volume: number }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const want = useRef({ muted, volume });
  want.current = { muted, volume };
  const apply = () => {
    const v = ref.current;
    if (!v) return;
    const w = want.current;
    v.volume = Math.min(1, Math.max(0, w.volume)); // iOS ignores this (always 1): there the speaker buttons are on / off only
    v.muted = w.muted;
    if (v.paused) {
      void v.play().catch(() => {
        // a refused play with sound: carry on muted rather than freezing the tile
        v.muted = true;
        void v.play().catch(() => undefined);
      });
    }
  };
  useEffect(() => {
    if (started) apply();
  }, [muted, volume, started]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    setFailed(null);
    setStarted(false);
    v.muted = true;
    const onError = () => setFailed('This stream stopped. Select the tile to open it full screen.');
    const onPlaying = () => (setFailed(null), setStarted(true));
    // a live tile that pauses by itself (a stall, the OS, a tab switch) starts again; the person never paused a tile
    const onPause = () => {
      if (!v.ended && document.visibilityState !== 'hidden') setTimeout(() => ref.current && ref.current.paused && apply(), 300);
    };
    const onVisible = () => document.visibilityState === 'visible' && apply();
    v.addEventListener('error', onError);
    v.addEventListener('playing', onPlaying);
    v.addEventListener('pause', onPause);
    document.addEventListener('visibilitychange', onVisible);
    const detach = attachStream(v, session.url, session.protocol, {
      // a quarter-screen tile never needs the full ladder: the rung that fits it, a short buffer (four streams at once)
      config: { capLevelToPlayerSize: true, maxBufferLength: 10, maxMaxBufferLength: 16, backBufferLength: 0 },
      onFatal: () => setFailed('This stream stopped. Select the tile to open it full screen.'),
      onLoadError: () => setFailed('This stream can’t play in Multiview here.'),
    });
    void v.play().catch(() => undefined);
    return () => {
      v.removeEventListener('error', onError);
      v.removeEventListener('playing', onPlaying);
      v.removeEventListener('pause', onPause);
      document.removeEventListener('visibilitychange', onVisible);
      detach();
      v.removeAttribute('src');
      v.load();
    };
  }, [session]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <video ref={ref} className="mv-video" autoPlay muted playsInline loop data-testid="mv-video" />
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
      <p className="muted page-sub">Control another evsiu Media or Jellyfin player signed in to your server, or hand playback to it.</p>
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
  const [find, setFind] = usePageState('find', '', true);
  useInitialFocus(data?.items.length ? 'COL-0' : null, [!!data]);
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Spinner />;
  return (
    <div className="page collection-page list-page" data-testid="collection-page">
      <div className="collection-hero">
        <Art image={data.backdrop} className="collection-bg" w={1280} />
        <div className="collection-meta">
          <span className="kicker">Collection</span>
          <h1 className="page-title">{data.name}</h1>
          <p className="muted">{data.overview}</p>
        </div>
      </div>
      <FindBand value={find} onChange={setFind} placeholder="Search this collection" focusKey="COL-FIND" testId="collection-find" />
      <TitleGrid items={data.items.filter((t) => matchesAll(find, `${t.title} ${t.year || ''}`))} focusPrefix="COL" />
    </div>
  );
}
