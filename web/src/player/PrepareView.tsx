import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { prepareVerdict, type Stamped } from '../../../shared/prepare-budget';
import { isNoRelease, isNotReleased, prepareNotice } from '../../../shared/prepare-stage';
import { fmtBytes, fmtElapsed, fmtSpeed, measure, type Measure } from '../../../shared/prepare-eta';
import type { PrepareEvent, PrepareStep, TitleDetail } from '../../../shared/types';
import { Icon } from '../components/Icon';
import { Art, GlassLoader } from '../components/ui';
import { STAGES, swarmProgressFrom } from '../fx/swarm';
import { prepareFx, swarmStill } from '../fx/prepareFx';
import { useTitleLoaderPalette } from '../fx/useTitleLoaderPalette';
import { STAGE_CAPTION, nextProgress, seedWeights, type PrepareKind, type ProgressState, type StageWeights } from '../../../shared/prepare-progress';
import { artRaw, sizedUrl } from '../components/art';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { clearPrepareStart, prepareStartedAt } from '../data/store';
import { useApp } from '../app/context';
import { invalidateTitle } from '../data/prefetch';

// evsiu Media streams from Usenet: nothing here says "download".
const STEPS: { step: PrepareStep; label: string; stage: string }[] = [
  { step: 'requested', label: 'Requested', stage: STAGES[0] },
  { step: 'searching', label: 'Finding a copy', stage: STAGES[1] },
  { step: 'found', label: 'Copy found', stage: STAGES[2] },
  { step: 'mounted', label: 'Connected', stage: STAGES[3] },
  { step: 'library', label: 'Added to your library', stage: STAGES[3] },
  { step: 'ready', label: 'Ready to play', stage: STAGES[4] },
];

/** The stage ledger: rows come from the progress model's own stage ids (shared/prepare-progress.ts WORK_STAGES + ready); names are the swarm's STAGES, "Checking it plays" is the model's `verifying` stage. `at` = the step whose arrival time stamps the row. */
const LEDGER: { id: string; label: string; ids: string[]; at?: PrepareStep[] }[] = [
  { id: 'resolve', label: STAGES[0], ids: ['request', 'adding'], at: ['requested'] },
  { id: 'search', label: STAGES[1], ids: ['searching'], at: ['searching'] },
  { id: 'grab', label: STAGES[2], ids: ['chosen', 'fetching'], at: ['found'] },
  { id: 'import', label: STAGES[3], ids: ['importing', 'library'], at: ['mounted', 'library'] },
  { id: 'verify', label: 'Checking it plays', ids: ['verifying'] },
  { id: 'ready', label: STAGES[4], ids: ['ready'], at: ['ready'] },
];

/** loader size in css px for the viewport: the swarm is drawn at exactly this size x DPR device pixels (never scaled by CSS) */
/** stage seconds for the progress model: this server's finished preparations when it has >= 3, else the built-in seed (GET /api/prepare/weights) */
function useStageWeights(kind: PrepareKind): StageWeights {
  const [w, setW] = useState<StageWeights>(() => seedWeights(kind));
  useEffect(() => {
    let live = true;
    void fetch('/api/prepare/weights', { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((b: Record<string, StageWeights> | null) => live && b?.[kind]?.sec && setW(b[kind]!))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [kind]);
  return w;
}

function useOffline(): boolean {
  const [off, setOff] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false);
  useEffect(() => {
    const on = () => setOff(navigator.onLine === false);
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', on);
    };
  }, []);
  return off;
}

function useLoaderSize(): number {
  const calc = () => {
    const w = window.innerWidth, h = window.innerHeight;
    const byW = w >= 1600 ? 560 : w >= 861 ? 400 : 260;
    const html = document.documentElement;
    // a TV never draws the swarm under 440 px (the ledger sits beside it); elsewhere it may shrink with the height
    if (html.classList.contains('layout-tv') || html.classList.contains('native-tv')) return Math.max(440, Math.min(byW, Math.round(h * 0.7)));
    return Math.max(200, Math.min(byW, Math.round(h * 0.56)));
  };
  const [n, setN] = useState(calc);
  useEffect(() => {
    const on = () => setN(calc());
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return n;
}
interface Props {
  title: TitleDetail;
  /** "S1 · E3  Name" when it is one episode that is being fetched */
  episodeLabel?: string;
  events: PrepareEvent[];
  /** the same events with arrival times (time budget, shared/prepare-budget.ts) */
  stamps?: Stamped[];
  onLeave: () => void;
  /** register "tell me when it's ready" (BFF watch + in-app / Web Push), then leave */
  onNotify?: () => void;
  /** "Search again" on the not-available state: ask the arr to look once more (episodes: a new EpisodeSearch) */
  onRetry?: () => void;
  /** "Cancel": stop the fetch and keep nothing (server/src/catalog/catalog.ts cancelPrepare); the parent leaves when it is done */
  onCancel?: () => Promise<void> | void;
  /** the swarm finished forming its tick and handing off after "ready": the parent may start the player now */
  onFinished?: () => void;
}

/**
 * The Preparing screen. What it shows is what is really known: the step Radarr / Sonarr / Seerr report, the time since it started,
 * and — only while a release is actually loading — real bytes, speed and a time left worked out from that speed (shared/prepare-eta.ts).
 * Before and after that there is no measurable progress, so there is no percentage: a moving bar and the elapsed time instead.
 */
export function PrepareView({ title, episodeLabel, events, stamps, onLeave, onNotify, onRetry, onCancel, onFinished }: Props) {
  const [cancelling, setCancelling] = useState(false);
  // where the copy comes from, its size, the server's own words: for the person who runs the server, on request
  const admin = !!useApp().profile?.isAdmin;
  const [details, setDetails] = useState(false);
  // the title page (and its cards) must show "Getting ready" at once, not the page as it was before Play
  useEffect(() => () => invalidateTitle(title.kind, title.id), [title.kind, title.id]);
  const loaderSize = useLoaderSize();
  const offline = useOffline();
  // each time "that source didn't work" appears the swarm sheds droplets once (a retry is visible, nothing else changes)
  const modelState = useRef<ProgressState | undefined>(undefined);
  useInitialFocus('PREP-notify', []);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  // when the server supplies no elapsedMs the clock is kept on this device, per title / episode (30 min), so leaving and coming back continues it
  const startKey = `${title.id}:${episodeLabel ?? ''}`;
  const [firstSeen] = useState(() => prepareStartedAt(startKey));
  const stampList = stamps ?? events.map((e) => ({ e, at: now }));
  const last = events[events.length - 1];
  const steps = STEPS;
  const idx = (step?: PrepareStep) => Math.max(0, steps.findIndex((s) => s.step === step));
  // forward only: the furthest step ever reached (a retry or a second queue item must not move the screen back)
  const furthest = useRef(0);
  const latestIdx = last?.step === 'ready' ? steps.length - 1 : idx(last?.step);
  furthest.current = Math.max(furthest.current, ...events.map((e) => idx(e.step)), latestIdx);
  const activeIdx = furthest.current;
  // when each step was first reached (real arrival times)
  const reachedAt = new Map<PrepareStep, number>();
  for (const x of stampList) if (!reachedAt.has(x.e.step)) reachedAt.set(x.e.step, x.at);
  // the server keeps the clock (server/src/pipeline/prepare-track.ts): leaving and coming back continues the same count instead of restarting at 0:00
  const lastStamp = stampList[stampList.length - 1];
  // (the clock figures come from the SAME poll as the stamp: `last` is the latest visible step, which can be several polls older, and
  // pairing its elapsed time with a newer arrival time pushed the start later on every poll, so the count stalled or jumped back)
  const live = lastStamp?.e;
  const serverKnown = live?.elapsedMs !== undefined && lastStamp;
  const startedAt = serverKnown ? lastStamp.at - live!.elapsedMs! : Math.min(firstSeen, stampList[0]?.at ?? now);
  if (serverKnown && live?.reachedMs) for (const [k, ms] of Object.entries(live.reachedMs)) reachedAt.set(k as PrepareStep, startedAt + ms!);
  const stepNow = last?.step;
  useEffect(() => {
    if (stepNow === 'ready' || stepNow === 'failed') clearPrepareStart(startKey);
  }, [stepNow, startKey]);
  // the bar only moves forward: once a release has been measured it stays determinate, a smaller reading (a retry with a new
  // release, a different queue item) never pulls it back, and once the source is connected it is full
  const held = useRef<Measure | null>(null);
  const fresh = measure(stampList);
  if (fresh.measured && (!held.current || fresh.fraction >= held.current.fraction)) held.current = fresh;
  let m: Measure = held.current ?? fresh;
  if (held.current && activeIdx >= idx('mounted')) m = { ...held.current, fraction: 1, doneBytes: held.current.sizeBytes, leftBytes: 0, etaSec: 0, speedBps: undefined };
  // no download numbers (Usenet is mounted, not downloaded): the bar stays indeterminate (nothing is measured, so no percentage is drawn);
  const verdict = prepareVerdict(stampList, now);
  const waiting = verdict.state !== 'ok';
  // the arr has no acceptable release (every copy blocklisted / failed / rejected): terminal, honest, with a retry
  // not out yet (a date, or none known): calm and honest, nothing failed, nothing to retry by hand; the server fetches it once it can exist
  const notOut = isNotReleased((live ?? last)?.stage);
  const noRelease = isNoRelease((live ?? last)?.stage) || notOut;
  // the request itself failed (the arr gave up): honest, with Retry; and the short state while a cancel is being carried out
  const failed = last?.step === 'failed' && !noRelease;
  // the file is here and being added to the library, or the source found did not work (another is being tried; the person may ask for one now)
  const notice = noRelease || failed || cancelling ? null : prepareNotice((live ?? last)?.stage);
  // nothing is on its way any more: the title page goes back to Play
  const ended = failed || noRelease;
  const endedRef = useRef(ended);
  endedRef.current = ended;
  useEffect(() => () => void (endedRef.current && clearPrepareStart(startKey)), [startKey]);
  // nothing was looked for: search itself is down, and the server tries again by itself
  const searchDown = (live ?? last)?.stage === 'indexers-down';
  const kicker = cancelling ? 'Cancelling…' : searchDown ? 'Waiting for search' : failed ? 'Could not finish' : notOut ? 'Not released yet' : noRelease ? 'Not available right now' : notice === 'importing' ? 'Adding it to the library' : notice === 'try-another' ? 'That copy didn’t work' : verdict.state === 'stuck' ? 'Waiting on the server' : verdict.state === 'slow' ? 'Taking longer than usual' : episodeLabel ? 'Getting your episode' : 'Getting it ready';
  // the swarm is the ONE progress indicator: real step (+ measured bytes while a source loads, + this step's time against what it usually takes)
  // the swarm is the ONE progress indicator, driven by the honest model (shared/prepare-progress.ts): monotonic, a retry is droplets (not a
  // step back), a stall is a slower dimmer swarm, nothing known = an idle swarm. The model's fraction is mapped onto the swarm's four stage
  // groups with the model's own stage weights, so the swarm's structure and the stage caption agree.
  const kind = episodeLabel ? 'episode' : 'movie';
  const weights = useStageWeights(kind);
  const pe = live ?? last;
  const model = nextProgress(modelState.current, { kind, now, event: pe, speedBps: m.speedBps }, weights);
  modelState.current = model.state;
  const view = model.view;
  const progress = last?.step === 'ready' ? 1 : view.fraction === undefined || view.mode === 'unknown' ? null : swarmProgressFrom(view.fraction, weights.sec);
  const stageGroup: Record<string, number> = { request: 0, adding: 0, searching: 1, chosen: 2, fetching: 2, importing: 3, library: 3, verifying: 3, ready: 4 };
  const modelStage = view.stageId ? STAGES[stageGroup[view.stageId] ?? 0] : undefined;
  const stageName = offline && last?.step !== 'ready' ? 'You’re offline' : cancelling ? 'Cancelling' : searchDown ? 'Search is down' : failed ? 'Could not finish' : notOut ? 'Not out yet' : noRelease ? 'No copy found' : last?.step === 'ready' ? 'Ready' : view.stageId === 'verifying' ? STAGE_CAPTION.verifying : view.retrying ? 'Trying another copy' : modelStage ?? steps[activeIdx]!.stage;
  const stalledNow = view.stalled || waiting || noRelease || cancelling;
  const hint = cancelling || failed || noRelease || searchDown ? null : pe?.degraded ? 'Reconnecting to your services' : view.stalled || verdict.state === 'stuck' ? 'Waiting on the server' : verdict.state === 'slow' || view.slow ? 'Taking longer than usual' : null;
  // source line: only what the server sent; each part is shown only when present
  const src = pe?.source;
  const bits: string[] = [];
  if (src?.indexer) bits.push(`from ${src.indexer}`);
  if (src?.sizeBytes) bits.push(fmtBytes(src.sizeBytes));
  if (src?.protocol) bits.push(src.protocol);
  if (pe?.indexers) bits.push(`${pe.indexers} indexer${pe.indexers === 1 ? '' : 's'} searched`);
  if (pe?.queue && pe.queue.ahead > 0) bits.push(`${pe.queue.ahead} ahead in the queue`);
  if (pe?.items && pe.items.queued + pe.items.imported > 0) bits.push(`${pe.items.imported} of ${pe.items.queued + pe.items.imported} imported`);
  if (view.retries > 0) bits.push(`${view.retries} ${view.retries === 1 ? 'retry' : 'retries'}`);
  if (m.measured) bits.push(`${fmtBytes(m.doneBytes!)} of ${fmtBytes(m.sizeBytes!)}`, ...(m.speedBps ? [fmtSpeed(m.speedBps)] : []));
  const sourceLine = bits.join(' · ');
  // everyone reads the same plain line; the server's own words only when something is in the way (they say what)
  const trouble = failed || searchDown || noRelease || view.stalled || !!pe?.degraded;
  const line = cancelling ? 'Stopping and removing partial files. This takes a few seconds.' : trouble && last?.message ? last.message : 'It plays by itself when it’s ready.';
  const ready = last?.step === 'ready';
  const rankOfId = (id: string) => LEDGER.findIndex((r) => r.ids.includes(id));
  // the active row: the model's stage when it has one, else the furthest step reached; everything before it is done
  const activeRow = ready ? LEDGER.length - 1 : Math.max(view.stageId ? rankOfId(view.stageId) : -1, LEDGER.findIndex((r) => r.at?.some((st) => st === steps[activeIdx]?.step)), 0);
  const rowTime = (r: (typeof LEDGER)[number]): number | undefined => {
    for (const st of r.at ?? []) {
      const t = reachedAt.get(st);
      if (t !== undefined) return t - startedAt;
    }
    return undefined;
  };
  const liveFigure = m.measured && !noRelease ? `${Math.round(m.fraction * 100)}%` : '';
  // nothing but "waiting" is known: the hero arrangement (swarm centred and large, title under it)
  const tvLayout = typeof document !== 'undefined' && (document.documentElement.classList.contains('layout-tv') || document.documentElement.classList.contains('native-tv'));
  // (on a TV under 900 px tall the 440 px swarm and a centred title would not fit: it keeps the side-by-side arrangement)
  const hero = (!tvLayout || window.innerHeight >= 900) && !failed && !noRelease && !cancelling && !ready && (events.length === 0 || (last?.step === 'requested' && !src && !pe?.queue && !m.measured));
  const artUrl = artRaw(title.backdrop) ? sizedUrl(artRaw(title.backdrop)!, 96) : undefined;
  const paused = !!(view.stalled && /paused/i.test(pe?.message ?? ''));
  // the bubbles take the title's own colour (the same vivid rule as the player's loaders), not the per-stage colours
  const loaderPal = useTitleLoaderPalette(title, null);
  const tint = loaderPal[0]; // the step list's accent: the bubbles' own colour
  const fx0 = prepareFx({ size: Math.round(loaderSize * 1.25), ready: last?.step === 'ready', failed, noRelease: noRelease && !notOut, notOut, cancelling, paused, offline, retries: view.retries, still: swarmStill() });
  const fx = fx0 && { ...fx0, stageColor: undefined };
  const art = artUrl;
  return (
    <div className="prepare" data-testid="prepare" data-step={last?.step ?? 'requested'} data-stage={last?.stage ?? ''} data-cancelling={cancelling ? '1' : '0'} data-failed={failed ? '1' : '0'} data-notice={notice ?? ''} data-verdict={notOut ? 'not-released' : noRelease ? 'no-release' : verdict.state} data-measured={m.measured ? '1' : '0'} data-layout={hero ? 'hero' : 'ledger'} style={tint ? ({ ['--prep-tint' as string]: tint } as CSSProperties) : undefined}>
      <div className="prepare-bg" aria-hidden="true">
        <Art image={title.backdrop} eager />
        <div className="prepare-veil" />
        <div className="prepare-beam" />
      </div>
      <div className="prepare-layout">
        {/* the one indicator: the swarm. Always mounted (never remounted between states), so every change is a glide */}
        <div className="prepare-loader" data-testid="prepare-loader" data-progress={progress === null ? "" : progress.toFixed(2)}>
          <GlassLoader size={loaderSize} label={`Preparing: ${stageName}`} progress={progress} art={art} palette={loaderPal} failed={failed} ready={last?.step === 'ready'} stalled={stalledNow} shedSeq={view.retries} taskKey={startKey} fx={fx} onFinished={onFinished} />
          <span className="prepare-stage" data-testid="prepare-stage" aria-live="polite">{stageName}</span>
          {hint && <span className="prepare-hint" data-testid="prepare-hint">{hint}</span>}
        </div>
        <div className="prepare-body">
          <div className="prepare-headtext">
            <span className="kicker">{kicker}</span>
            <h1 className="prepare-title">{title.title}</h1>
            {episodeLabel && <span className="prepare-ep">{episodeLabel}</span>}
          </div>

          <div className="prepare-meter" data-testid="prepare-meter" role="progressbar" aria-label={`Preparing ${title.title}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={!noRelease && m.measured ? Math.round(m.fraction * 100) : undefined}>
            <div className="prepare-numbers">
              {noRelease ? (
                <>
                  <span data-testid="prepare-halted">{notOut ? 'Waiting for its release' : `Stopped at “${steps[activeIdx]?.label ?? 'Finding a copy'}”`}</span>
                  <span data-testid="prepare-eta">{notOut ? 'Nothing to fetch yet' : 'Nothing to wait for right now'}</span>
                </>
              ) : m.measured ? (
                <>
                  <span className="prepare-pct" data-testid="prepare-pct">
                    {Math.round(m.fraction * 100)}%
                  </span>
                </>
              ) : null}
              {!noRelease && (
                <span className="prepare-elapsed" data-testid="prepare-elapsed">
                  {fmtElapsed(now - startedAt)} elapsed
                </span>
              )}
            </div>
          </div>

          {/* source line: only what the server reported (its own message; the size once a release is being measured); nothing is invented */}
          <p className="prepare-msg" data-testid="prepare-msg" role="status" aria-live="polite">
            {line}
          </p>
          {admin && details && !cancelling && (
            <p className="prepare-source muted" data-testid="prepare-source">
              {[trouble ? '' : last?.message, sourceLine].filter(Boolean).join(' · ') || 'Nothing to show yet'}
            </p>
          )}
          {notOut && (
            <p className="prepare-msg muted" data-testid="prepare-not-released">
              This isn’t out yet, so there is nothing to fetch. Nothing is wrong: it is kept on your list and fetched automatically once it can be found.
            </p>
          )}
          {noRelease && !notOut && (
            <p className="prepare-msg muted" data-testid="prepare-no-release">
              No working copy of this can be found right now. Nothing is wrong on your side: we’ll keep checking for new uploads, and you can search again at any time.
            </p>
          )}
          {notice === 'importing' && (
            <p className="prepare-msg muted" data-testid="prepare-importing">
              It has arrived and is being added to your library. This takes a few seconds, then it plays.
            </p>
          )}
          {notice === 'try-another' && (
            <p className="prepare-msg muted" data-testid="prepare-try-another-note">
              The copy that was found can’t be used. Another one is already being tried; you can also ask for a different one right now.
            </p>
          )}
          {verdict.state === 'slow' && !noRelease && !searchDown && (
            <p className="prepare-msg muted" data-testid="prepare-verdict" data-state="slow">
              {verdict.reason} You don’t have to wait here: we’ll tell you when it’s ready.
            </p>
          )}
          {verdict.state === 'stuck' && !noRelease && !searchDown && (
            <p className="prepare-msg muted" data-testid="prepare-verdict" data-state="stuck">
              This won’t start on its own soon. Leave it with us: it keeps trying and we’ll tell you the moment it’s ready.
            </p>
          )}

          {/* the stage ledger: a check when done, a dot (and the live figure) on the active row, the time each stage was reached; rows not reached are dimmed */}
          <ol className="prepare-ledger" data-testid="prepare-ledger" aria-label="Stages">
            {LEDGER.map((r, i) => {
              const done = i < activeRow || ready;
              const active = i === activeRow && !ready;
              const t = rowTime(r);
              return (
                <li key={r.id} className={done ? 'done' : active ? (noRelease ? 'halted' : 'active') : 'todo'} data-testid={`step-${r.id}`} aria-current={active ? 'step' : undefined}>
                  <span className="ledger-mark" aria-hidden="true">{done ? <Icon name="check" size={18} /> : active ? <i className="ledger-dot" /> : <i className="ledger-ring" />}</span>
                  <span className="step-label">{r.label}</span>
                  <span className="ledger-fig">{active ? liveFigure : ''}</span>
                  <span className="step-time">{!noRelease && t !== undefined && (done || active) ? fmtElapsed(t) : ''}</span>
                </li>
              );
            })}
          </ol>

          <FocusSection focusKey="PREP" className="prepare-actions" row>
            {notice === 'try-another' && onRetry && (
              <Focusable className="btn btn-primary" focusKey="PREP-another" onEnter={onRetry} testId="prepare-try-another">
                <Icon name="restart" size={18} /> Try another copy
              </Focusable>
            )}
            {(failed || (noRelease && !notOut)) && onRetry && (
              <Focusable className="btn btn-primary" focusKey="PREP-retry" onEnter={onRetry} testId="prepare-retry">
                <Icon name="restart" size={18} /> {failed ? 'Retry' : 'Search again'}
              </Focusable>
            )}
            <Focusable className={`btn${waiting && !noRelease ? ' btn-primary' : ''}`} focusKey="PREP-notify" onEnter={onNotify ?? onLeave} testId={onNotify ? 'prepare-notify' : 'prepare-leave'}>
              <Icon name="bell" size={18} /> Notify me when it’s ready
            </Focusable>
            {onNotify && (
              <Focusable className="btn" focusKey="PREP-leave" onEnter={onLeave} testId="prepare-leave">
                Back
              </Focusable>
            )}
            {admin && !noRelease && (
              <Focusable className="btn" focusKey="PREP-details" onEnter={() => setDetails((v) => !v)} selected={details} testId="prepare-details">
                {details ? 'Hide details' : 'Details'}
              </Focusable>
            )}
            {onCancel && last?.step !== 'ready' && (
              <Focusable
                className="btn prepare-cancel"
                focusKey="PREP-cancel"
                onEnter={() => {
                  if (cancelling) return;
                  setCancelling(true);
                  clearPrepareStart(startKey); // a later attempt at this title starts its own clock
                  void Promise.resolve(onCancel()).finally(() => setCancelling(false));
                }}
                testId="prepare-cancel"
                {...(cancelling ? { unavailable: 'Cancelling…' } : {})}
              >
                <Icon name="close" size={18} /> {cancelling ? 'Cancelling…' : 'Cancel'}
              </Focusable>
            )}
          </FocusSection>
          <p className="muted small">{notOut ? 'You can leave; it is fetched automatically once it is out.' : noRelease ? 'You can leave; it keeps checking for new uploads.' : waiting ? 'You can leave; it keeps going.' : 'You can leave this screen. It keeps going in the background.'}</p>
        </div>
      </div>
    </div>
  );
}
