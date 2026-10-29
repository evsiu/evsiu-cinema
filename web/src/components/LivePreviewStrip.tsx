// "Live now" strip on the Live page: your starred channels as small muted live pictures. Select a tile to open the
// channel full screen. Streams start only while the strip is on screen and stop when it leaves or the page closes;
// at most 2 on a phone and 4 elsewhere (the same decoder budget as Multiview).
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { multiviewMax } from '../../../shared/quality/caps';
import type { LiveChannel, PlaybackSession } from '../../../shared/types';
import { useApp } from '../app/context';
import { proc } from '../art/procedural';
import { Focusable, FocusSection } from '../nav/spatial';
import { Art } from './ui';
import { attachStream } from '../player/hls';

const isPhone = () => typeof matchMedia !== 'undefined' && matchMedia('(max-width: 760px)').matches;

function PreviewVideo({ session }: { session: PlaybackSession }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [live, setLive] = useState(false);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const on = () => setLive(true);
    v.addEventListener('playing', on);
    // small muted tiles: the lowest rung that fits the tile, a short buffer — four full-quality live streams at once is what made them choppy
    const detach = attachStream(v, session.url, session.protocol, { config: { capLevelToPlayerSize: true, startLevel: 0, maxBufferLength: 8, maxMaxBufferLength: 12, backBufferLength: 0, abrEwmaDefaultEstimate: 1_000_000 }, onFatal: () => setLive(false), onLoadError: () => setLive(false) });
    void v.play().catch(() => undefined);
    return () => {
      v.removeEventListener('playing', on);
      detach();
      v.removeAttribute('src');
      v.load();
    };
  }, [session]);
  return <video ref={ref} className={`lps-video${live ? ' on' : ''}`} muted autoPlay playsInline data-testid="lps-video" />;
}

export function LivePreviewStrip({ channels, heading = 'your starred channels', starredOnly = true }: { channels: LiveChannel[]; heading?: string; starredOnly?: boolean }) {
  const { source } = useApp();
  const nav = useNavigate();
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [sessions, setSessions] = useState<Record<string, PlaybackSession>>({});
  // TVs (a Fire Stick has two hardware decoders and a WebView that composites <video> poorly): every tile is shown, but
  // only the FOCUSED one plays (after a short dwell), at the lowest rung; four simultaneous streams were the grey tiles.
  const tvLayout = typeof document !== 'undefined' && document.documentElement.classList.contains('layout-tv');
  const max = tvLayout ? 4 : Math.min(isPhone() ? 2 : 4, multiviewMax(source.caps().cls));
  const favs = (starredOnly ? channels.filter((c) => c.favorite) : channels).slice(0, max);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [dwellId, setDwellId] = useState<string | null>(null);
  useEffect(() => {
    if (!tvLayout) return;
    const t = setTimeout(() => setDwellId(focusId), focusId ? 450 : 0);
    return () => clearTimeout(t);
  }, [focusId, tvLayout]);
  const playing = tvLayout ? favs.filter((c) => c.id === dwellId) : favs;
  const key = playing.map((c) => c.id).join(',');

  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === 'undefined') return setVisible(true);
    const io = new IntersectionObserver(([e]) => setVisible(!!e?.isIntersecting && !document.hidden), { threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, [key]);

  useEffect(() => {
    if (!visible || !playing.length) return;
    let alive = true;
    const started: PlaybackSession[] = [];
    void Promise.all(
      playing.map((c) =>
        source.startPlayback(c.id, { preview: true, maxBitrateMbps: 2.5 }).then(
          (s) => {
            started.push(s);
            return [c.id, s] as const;
          },
          () => null,
        ),
      ),
    ).then((r) => {
      if (alive) setSessions(Object.fromEntries(r.filter((x): x is readonly [string, PlaybackSession] => !!x)));
      else for (const s of started) void source.reportPlayback(s, 0, 'stop').catch(() => undefined);
    });
    return () => {
      alive = false;
      setSessions({});
      for (const s of started) void source.reportPlayback(s, 0, 'stop').catch(() => undefined);
    };
  }, [visible, key]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!favs.length) return null;
  return (
    <section className="lps" ref={box} data-testid="live-preview-strip" aria-label="Your channels, live now">
      <h2 className="lps-title">Live now <span className="muted">· {heading}</span></h2>
      <FocusSection focusKey="LPS" className="lps-row" row>
        {favs.map((c, i) => {
          const now = c.programs.find((p) => Date.parse(p.start) <= Date.now() && Date.parse(p.end) > Date.now());
          return (
            <Focusable key={c.id} focusKey={`LPS-${i}`} className="lps-tile" onEnter={() => nav(`/play/${encodeURIComponent(c.id)}?channel=1`)} onFocused={() => setFocusId(c.id)} label={`${c.name}${now ? `, now ${now.title}` : ''}`} testId={`lps-${c.id}`}>
              <div className="lps-pic">
                <div className="lps-logo"><Art image={c.logo ?? proc(c.logoSeed, c.name, 'logo')} w={240} /></div>
                {sessions[c.id] && <PreviewVideo session={sessions[c.id]!} />}
                <span className="lps-badge">LIVE</span>
              </div>
              <div className="lps-meta">
                <span className="lps-name">{c.name}</span>
                {now && <span className="lps-now muted">{now.title}</span>}
              </div>
            </Focusable>
          );
        })}
      </FocusSection>
    </section>
  );
}
