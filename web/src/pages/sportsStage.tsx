// The Watch stage (hub, Watch view): a rail of what is live on the left, a muted live picture of the focused one beside it.
// Moving the D-pad down the rail changes the picture (after a short pause on a TV, so skimming never starts a stream);
// OK plays it full screen. One preview stream at most on a TV (the same decoder budget as the time rail below).
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChannelLogo, logoMetaOf } from '../components/ChannelLogo';
import { Icon } from '../components/Icon';
import { PreviewVideo, useLivePreviews, usePreviewBudget } from '../components/livePreviews';
import { isTvLayout } from '../app/layout';
import { usePreviewFailures } from '../components/previewBudget';
import { proc } from '../art/procedural';
import { Focusable, FocusSection } from '../nav/spatial';
import { leagueById } from '../../../shared/sports';
import { leagueMark, type StageItem } from '../../../shared/sports-live';
import { Badge } from './sportsHub';
import { StageBar, useStageSound } from '../components/StageControls';
import '../styles/sports4.css';
import '../styles/sports-b3.css';

const playPath = (id: string) => `/play/${encodeURIComponent(id)}?channel=1`;

export function LiveStage({ items, hide }: { items: StageItem[]; hide: boolean }) {
  const nav = useNavigate();
  const tv = isTvLayout();
  const budget = usePreviewBudget();
  const [sel, setSel] = useState(0);
  const [dwell, setDwell] = useState<string | null>(null);
  const [onScreen, setOnScreen] = useState(false);
  const box = useRef<HTMLElement>(null);
  const cur = items[Math.min(sel, items.length - 1)];
  const curId = cur?.channel?.id ?? null;

  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === 'undefined') return setOnScreen(true);
    const io = new IntersectionObserver(([e]) => setOnScreen(!!e?.isIntersecting && !document.hidden), { threshold: 0.25 });
    io.observe(el);
    return () => io.disconnect();
  }, [items.length > 0]);
  // a TV waits for focus to settle before it asks for a stream; a phone or desktop starts the first one at once
  useEffect(() => {
    if (!tv) return setDwell(curId);
    const t = setTimeout(() => setDwell(curId), 500);
    return () => clearTimeout(t);
  }, [curId, tv]);
  const wanted = useMemo(() => (dwell && dwell === curId && budget > 0 ? [dwell] : []), [dwell, curId, budget]);
  const failures = usePreviewFailures();
  const { sessions, bump, fail, policy } = useLivePreviews('stage', wanted.filter((id) => !failures.failed.has(id)), onScreen, failures);
  // the stage plays with sound and its own controls (play / pause, live scrub, volume, audio track, full screen)
  const snd = useStageSound(curId, onScreen && !!curId, () => curId && nav(playPath(curId)));

  if (!cur) return null;
  const g = cur.game?.game;
  const lg = cur.game ? leagueById(cur.game.league) : undefined;
  const session = curId ? sessions[curId] : undefined;
  const logo = cur.channel ? (cur.channel.logo ?? proc(cur.channel.logoSeed, cur.channel.name, 'logo')) : undefined;
  const openGame = () => cur.game && nav(`/sports/game/${encodeURIComponent(cur.game.league)}/${encodeURIComponent(cur.game.game.id)}`);
  const MAXR = 5;
  const shownItems = items.slice(0, MAXR);
  // keep the selected one in the list even when it is past the cut
  const listed = sel >= MAXR && items[sel] ? [...shownItems.slice(0, MAXR - 1), items[sel]!] : shownItems;
  return (
    <section className="s4-stage b3-stage" ref={box} data-testid="sports-stage" data-preview={policy.mode === 'stream' ? 'stream' : `still:${policy.reason}`} data-engine={policy.engine} data-device={policy.device} aria-label="Live now">
      <div className="s4-stage-pic" data-testid="stage-pic">
        {logo && <ChannelLogo image={logo} seed={cur.channel!.id} meta={cur.channel ? logoMetaOf(cur.channel) : undefined} className="s4-stage-logo" />}
        {session && <PreviewVideo key={`${session.url}#${snd.nonce}`} session={session} sound={snd.sound} onFail={() => curId && fail(curId)} />}
        {session && <StageBar snd={snd} />}
        <span className="tl-badge live s4-stage-live"><i />LIVE</span>
        {g?.sides && (
          <span className="b3-bug">
            {g.sides.map((s) => (s.short || s.name)).join(' · ')}{!hide && g.state === 'in' ? ` · ${g.detail}` : ''}
          </span>
        )}
        {!cur.channel && <span className="s4-stage-nofeed">None of your channels carries this game</span>}
      </div>
      <div className="s4-stage-info b3-card">
        <span className="s4-kick"><i className="b3-livedot" />{lg ? lg.name : 'On a sports channel'}{g ? ` · ${hide ? 'Live' : g.detail}` : ''}</span>
        {g?.sides ? (
          <div className="s4-stage-board">
            {g.sides.map((s) => (
              <div key={s.name} className={`s4-stage-side${s.winner ? ' win' : ''}`}>
                <Badge s={s} size={56} />
                <b>{s.name}</b>
                <strong>{hide ? '·' : s.score ?? ''}</strong>
              </div>
            ))}
            {g.venue && <small>{g.venue}</small>}
          </div>
        ) : (
          <h3 className="s4-stage-title">{cur.title}</h3>
        )}
        <FocusSection focusKey="STG-actions" className="s4-stage-actions" row>
          {cur.channel && (
            <Focusable className="btn btn-primary" onEnter={() => nav(playPath(cur.channel!.id))} testId="stage-watch" label={`Watch ${cur.title}`}>
              <Icon name="play" size={18} /> Watch full screen
            </Focusable>
          )}
          {cur.game && (
            <Focusable className="btn" onEnter={openGame} testId="stage-details" label="Game details">
              Game details
            </Focusable>
          )}
        </FocusSection>
      </div>
      <FocusSection focusKey="STG-rail" className="s4-stage-rail" testId="stage-rail">
        <h2 className="s4-stage-h"><i className="tl-dot" />Live now <small>{items.length}</small></h2>
        {listed.map((it) => {
          const i = items.indexOf(it);
          const gg = it.game?.game;
          const l = it.game ? leagueById(it.game.league) : undefined;
          return (
            <Focusable
              key={it.id}
              as="div"
              focusKey={`STG-${i}`}
              className={`s4-stage-item${i === sel ? ' on' : ''}${it.channel ? '' : ' nofeed'}`}
              onEnter={() => (it.channel ? nav(playPath(it.channel.id)) : it.game && nav(`/sports/game/${encodeURIComponent(it.game.league)}/${encodeURIComponent(it.game.game.id)}`))}
              onFocused={() => (bump(), setSel(i))}
              onPointerMove={() => (bump(), setSel(i))}
              testId={`stage-item-${i}`}
              label={`${it.title}${it.channel ? `, on ${it.channel.name}` : ', not on your channels'}`}
            >
              <span className="s4-stage-lg">{l ? leagueMark(l.short) : 'LIVE'}</span>
              <span className="s4-stage-t"><b>{it.title}</b><small>{it.sub}</small></span>
              {gg?.sides && !hide && <em>{gg.sides[0].score}–{gg.sides[1].score}</em>}
              {gg?.sides && hide && <em className="hid">·–·</em>}
            </Focusable>
          );
        })}
        {items.length > listed.length && <p className="b3-more">+ {items.length - listed.length} more live in the Timeline below</p>}
      </FocusSection>
    </section>
  );
}
