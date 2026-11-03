// "Live now" strip on the Live page: your starred channels as small muted live pictures. Select a tile to open the
// channel full screen. Streams start only while the strip is on screen and stop when it leaves or the page closes;
// every starred channel is a tile (the row scrolls), but at most 2 stream on a phone and 4 elsewhere (the same decoder budget as Multiview).
import { ChannelLogo, logoMetaOf } from './ChannelLogo';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { LiveChannel } from '../../../shared/types';
import { proc } from '../art/procedural';
import { Focusable, FocusSection } from '../nav/spatial';
import { starredStrip } from './starredStrip';
import { isTvLayout, PreviewVideo, usePreviewBudget, usePreviewSessions } from './livePreviews';

export function LivePreviewStrip({ channels, heading = 'your starred channels', starredOnly = true }: { channels: LiveChannel[]; heading?: string; starredOnly?: boolean }) {
  const nav = useNavigate();
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  // TVs (a Fire Stick has two hardware decoders and a WebView that composites <video> poorly): every tile is shown, but
  // only the FOCUSED one plays (after a short dwell), at the lowest rung; four simultaneous streams were the grey tiles.
  const tvLayout = isTvLayout();
  const max = usePreviewBudget();
  const favs = starredStrip(channels, starredOnly);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [dwellId, setDwellId] = useState<string | null>(null);
  useEffect(() => {
    if (!tvLayout) return;
    const t = setTimeout(() => setDwellId(focusId), focusId ? 450 : 0);
    return () => clearTimeout(t);
  }, [focusId, tvLayout]);
  const playing = tvLayout ? favs.filter((c) => c.id === dwellId) : favs.slice(0, max);
  const key = playing.map((c) => c.id).join(',');

  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === 'undefined') return setVisible(true);
    const io = new IntersectionObserver(([e]) => setVisible(!!e?.isIntersecting && !document.hidden), { threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, [key]);

  const sessions = usePreviewSessions(playing.map((c) => c.id), visible);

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
                {!c.logo && <span className="lps-fallback" aria-hidden="true">{c.name}</span>}
                <ChannelLogo image={c.logo ?? proc(c.logoSeed, c.name, 'logo')} seed={c.id} meta={logoMetaOf(c)} className="lps-logo" />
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
