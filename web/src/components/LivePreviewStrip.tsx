// "Live now" strip on the Live page: your starred channels as small muted live pictures. Select a tile to open the
// channel full screen. Streams start only while the strip is on screen and stop when it leaves or the page closes;
// every starred channel is a tile (the row scrolls); on a TV only the focused tile streams, on a phone at most 2 and elsewhere 4 (the Multiview budget).
// A tile shows its logo until its first frame is painted (never black), crossfades to the picture, and falls back to the logo if the stream fails.
import { useHueMap } from '../fx/titleHue';
import { ChannelLogo, logoMetaOf } from './ChannelLogo';
import { LiveThumb, thumbKindFor } from './LiveThumb';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import type { LiveChannel } from '../../../shared/types';
import { proc } from '../art/procedural';
import { Focusable, FocusSection } from '../nav/spatial';
import { starredStrip } from './starredStrip';
import { PreviewVideo, useLivePreviews, usePreviewBudget } from './livePreviews';
import { usePreviewFailures } from './previewBudget';
import { planPreviews, TV_DWELL_MS } from './livePreviewPlan';
import { useApp } from '../app/context';
import { createWarmScheduler, type WarmScheduler } from '../../../shared/live/warm';
import { isTvLayout } from '../app/layout';
import { VpnMark } from './VpnMark';
import { useFocusFollowsItem } from '../nav/followFocus';

export function LivePreviewStrip({ channels, heading = 'your starred channels', starredOnly = true }: { channels: LiveChannel[]; heading?: string; starredOnly?: boolean }) {
  const nav = useNavigate();
  const { source } = useApp();
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(true);
  // TVs (a Fire Stick decodes one stream well, a second one poorly): every tile is shown, but only the FOCUSED one plays (the first tile until the
  // D-pad has touched the row), at a tile-sized rendition; the focus neighbours are warmed on the server so the next move starts fast (livePreviewPlan.ts).
  const tvLayout = isTvLayout();
  const max = usePreviewBudget();
  const favs = starredStrip(channels, starredOnly);
  const favKeys = favs.map((c) => c.id).join(',');
  const favIds = useMemo(() => (favKeys ? favKeys.split(',') : []), [favKeys]);
  useFocusFollowsItem('LPS-', favIds);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [dwellId, setDwellId] = useState<string | null>(null);
  const failures = usePreviewFailures();
  const failed = failures.failed;
  // tiles inside the row's window (a row scrolled sideways on a phone must not keep decoding what is off screen)
  const [inView, setInView] = useState<string[] | null>(null);
  const [framed, setFramed] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!tvLayout) return;
    // the first tile starts at once; a focus move waits a beat so a held D-pad sweeping the row starts nothing
    const t = setTimeout(() => setDwellId(focusId), focusId ? TV_DWELL_MS : 0);
    return () => clearTimeout(t);
  }, [focusId, tvLayout]);
  // TV: once the D-pad has been on the row and then left it (to the tabs or the guide below), nothing streams until it comes back
  const [rowFocused, setRowFocused] = useState(true);
  useEffect(() => {
    const el = box.current;
    if (!tvLayout || !el || typeof MutationObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const has = !!el.querySelector('[data-focused="true"]');
      clearTimeout(timer);
      if (has) return setRowFocused(true);
      timer = setTimeout(() => setRowFocused(false), 500); // a focus move between two tiles passes through no-focus for a moment
    };
    const mo = new MutationObserver(check);
    mo.observe(el, { attributes: true, attributeFilter: ['data-focused'], subtree: true });
    return () => { mo.disconnect(); clearTimeout(timer); };
  }, [tvLayout, favs.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const everFocused = focusId !== null;
  const held = tvLayout && ((everFocused && dwellId !== focusId) || (everFocused && !rowFocused));
  const plan = held ? { play: [], warm: [] } : planPreviews({ ids: favs.filter((c) => !c.dead).map((c) => c.id).filter((id) => tvLayout || inView === null || inView.includes(id)), focusId: tvLayout ? dwellId : focusId, tv: tvLayout, max, failed });
  const playing = favs.filter((c) => plan.play.includes(c.id));
  const key = playing.map((c) => c.id).join(',');
  const { sessions, bump, fail, policy } = useLivePreviews('strip', playing.map((c) => c.id), visible, failures);
  const scheduler = useRef<WarmScheduler>();
  if (!scheduler.current) scheduler.current = createWarmScheduler((name) => source.warmChannel?.(name, true), { restMs: 120, minGapMs: 1700, sameMs: 9000 });
  useEffect(() => () => scheduler.current?.dispose(), []);
  // once the lead tile shows its picture (or is already given up on), the neighbours' start is prepared, nearest first
  const lead = plan.play[0];
  const leadDone = !lead || !!framed[lead] || failed.has(lead);
  const warmKey = leadDone && policy.mode === 'stream' ? plan.warm.join(',') : '';
  useEffect(() => {
    if (!warmKey || !source.warmChannel) return;
    const names = warmKey.split(',').map((id) => favs.find((c) => c.id === id)?.name).filter((n): n is string => !!n);
    const timers: ReturnType<typeof setTimeout>[] = [];
    names.forEach((n, i) => timers.push(setTimeout(() => scheduler.current?.rest(n), i * 1800)));
    return () => timers.forEach(clearTimeout);
  }, [warmKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === 'undefined') return setVisible(true);
    const io = new IntersectionObserver(([e]) => setVisible(!!e?.isIntersecting && !document.hidden), { threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, [key]);
  useEffect(() => {
    const row = box.current?.querySelector<HTMLElement>('.lps-row');
    if (tvLayout || !row || typeof IntersectionObserver === 'undefined') return setInView(null);
    const seen = new Set<string>();
    const io = new IntersectionObserver(
      (es) => {
        for (const e of es) {
          const id = (e.target as HTMLElement).dataset.cid;
          if (!id) continue;
          if (e.isIntersecting) seen.add(id);
          else seen.delete(id);
        }
        setInView([...seen]);
      },
      { root: row, threshold: 0.5 },
    );
    row.querySelectorAll<HTMLElement>('.lps-tile').forEach((n) => io.observe(n));
    return () => io.disconnect();
  }, [favs.map((c) => c.id).join(','), tvLayout]); // eslint-disable-line react-hooks/exhaustive-deps


  // hints of colour (idea 5): each tile glows in its channel logo's colour (a real logo only; LIVE stays red)
  const hues = useHueMap(favs.map((c) => ({ id: c.id, image: c.logo })));
  if (!favs.length) return null;
  return (
    <section className="lps" ref={box} data-testid="live-preview-strip" data-preview={policy.mode === 'stream' ? 'stream' : `still:${policy.reason}`} data-engine={policy.engine} data-device={policy.device} aria-label="Your channels, live now">
      <h2 className="lps-title">Live now <span className="muted">· {heading}</span></h2>
      <FocusSection focusKey="LPS" className="lps-row" row>
        {favs.map((c, i) => {
          const now = c.programs.find((p) => Date.parse(p.start) <= Date.now() && Date.parse(p.end) > Date.now());
          return (
            <Focusable key={`slot-${i}`} focusKey={`LPS-${i}`} className={`lps-tile${hues.has(c.id) ? ' hued' : ''}${c.dead ? ' dead' : ''}`} style={hues.has(c.id) ? ({ ['--th' as string]: String(hues.get(c.id)) } as CSSProperties) : undefined} onEnter={() => nav(`/play/${encodeURIComponent(c.id)}?channel=1`)} onFocused={() => (bump(), setFocusId(c.id))} onPointerMove={() => (bump(), !tvLayout && focusId !== c.id && setFocusId(c.id))} extraProps={{ 'data-cid': c.id }} label={`${c.name}${c.dead ? ', not on air right now' : now ? `, now ${now.title}` : ''}`} testId={`lps-${c.id}`}>
              <div className="lps-pic">
                {!c.logo && <span className="lps-fallback" aria-hidden="true">{c.name}</span>}
                <ChannelLogo image={c.logo ?? proc(c.logoSeed, c.name, 'logo')} seed={c.id} meta={logoMetaOf(c)} className="lps-logo" />
                {policy.mode === 'still' && policy.engine === 'none' && <LiveThumb name={c.name} kind={thumbKindFor(policy)} />}
                {sessions[c.id] && plan.play.includes(c.id) && <PreviewVideo key={sessions[c.id]!.playSessionId} session={sessions[c.id]!} onFail={() => fail(c.id)} onFrame={() => setFramed((m) => (m[c.id] ? m : { ...m, [c.id]: true }))} />}
                <span className="lps-badge">{c.dead ? 'OFF AIR' : 'LIVE'}</span>
                {c.vpn && <VpnMark c={c} />}
              </div>
              <div className="lps-meta">
                <span className="lps-name">{c.name}</span>
                {c.dead ? <span className="lps-now muted">Not on air right now</span> : now && <span className="lps-now muted">{now.title}</span>}
              </div>
            </Focusable>
          );
        })}
      </FocusSection>
    </section>
  );
}
