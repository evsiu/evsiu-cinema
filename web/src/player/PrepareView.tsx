import { useEffect, useRef, useState } from 'react';
import { prepareVerdict, type Stamped } from '../../../shared/prepare-budget';
import { activeIndexers, isNoRelease, isNotReleased, prepareNotice } from '../../../shared/prepare-stage';
import { fmtBytes, fmtElapsed, fmtEta, fmtSpeed, measure, type Measure } from '../../../shared/prepare-eta';
import type { Lane, PrepareEvent, PrepareStep, TitleDetail } from '../../../shared/types';
import { useApp } from '../app/context';
import { Icon } from '../components/Icon';
import { Art, GlassLoader } from '../components/ui';
import { artRaw, sizedUrl } from '../components/art';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { clearPrepareStart, prepareStartedAt } from '../data/store';

// evsiu Media streams from Usenet: nothing here says "download".
const STEPS: { step: PrepareStep; label: string }[] = [
  { step: 'requested', label: 'Requested' },
  { step: 'searching', label: 'Finding a source' },
  { step: 'found', label: 'Source found' },
  { step: 'mounted', label: 'Connected' },
  { step: 'library', label: 'Added to your library' },
  { step: 'ready', label: 'Ready to play' },
];
interface Props {
  title: TitleDetail;
  /** which lane was asked for (Play now / Best quality) */
  lane?: Lane;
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
  /** "Cancel": stop the fetch and keep nothing (server/src/catalog.ts cancelPrepare); the parent leaves when it is done */
  onCancel?: () => Promise<void> | void;
}

/**
 * The Preparing screen. What it shows is what is really known: the step Radarr / Sonarr / Seerr report, the time since it started,
 * and — only while a release is actually loading — real bytes, speed and a time left worked out from that speed (shared/prepare-eta.ts).
 * Before and after that there is no measurable progress, so there is no percentage: a moving bar and the elapsed time instead.
 */
export function PrepareView({ title, lane, episodeLabel, events, stamps, onLeave, onNotify, onRetry, onCancel }: Props) {
  const [cancelling, setCancelling] = useState(false);
  const { profile } = useApp();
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
  // the server keeps the clock (server/src/prepare-track.ts): leaving and coming back continues the same count instead of restarting at 0:00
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
  // only the written time left may use what this step usually takes here, and it says "about"
  const typical = live?.typicalSec ?? last?.typicalSec;
  const estimated = !m.measured && typical !== undefined;
  // source detail: only what the server really reported (an indexer count from the arr's own search message, the release size from its queue,
  // what this step usually takes from the finished ones); Usenet has no seeders or peers, so none are shown
  const indexers = events.reduce<number | null>((n, e) => { const k = activeIndexers(e.message); return k === null ? n : Math.max(n ?? 0, k); }, null);
  const sizeBytes = [...events].reverse().find((e) => e.sizeBytes !== undefined)?.sizeBytes;
  const detail: { k: string; v: string; t: string }[] = [];
  if (profile?.name) detail.push({ k: 'Requested by', v: profile.name, t: 'by' });
  if (lane) detail.push({ k: 'Quality', v: lane === 'best' ? 'Best quality (4K server)' : 'Play now', t: 'lane' });
  if (indexers !== null) detail.push({ k: 'Searched', v: `${indexers} ${indexers === 1 ? 'indexer' : 'indexers'}`, t: 'indexers' });
  if (sizeBytes && !m.measured) detail.push({ k: 'Release', v: fmtBytes(sizeBytes), t: 'size' });
  if (typical !== undefined) detail.push({ k: 'Usually', v: `about ${fmtEta(typical)}${(live ?? last)?.typicalFrom === 'history' ? ' here' : ''}`, t: 'typical' });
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
  const kicker = cancelling ? 'Cancelling…' : failed ? 'Could not finish' : notOut ? 'Not released yet' : noRelease ? 'Not available right now' : notice === 'importing' ? 'Importing' : notice === 'try-another' ? 'That source didn’t work' : verdict.state === 'stuck' ? 'Waiting on your NAS' : verdict.state === 'slow' ? 'Taking longer than usual' : episodeLabel ? 'Getting your episode' : 'Getting it ready';
  return (
    <div className="prepare" data-testid="prepare" data-step={last?.step ?? 'requested'} data-stage={last?.stage ?? ''} data-cancelling={cancelling ? '1' : '0'} data-failed={failed ? '1' : '0'} data-notice={notice ?? ''} data-verdict={notOut ? 'not-released' : noRelease ? 'no-release' : verdict.state} data-measured={m.measured ? '1' : '0'}>
      <div className="prepare-bg" aria-hidden="true">
        <Art image={title.backdrop} eager />
        <div className="prepare-veil" />
        <div className="prepare-beam" />
      </div>
      {!noRelease && !failed && !cancelling && (
            <div className="prepare-loader" data-testid="prepare-loader" aria-hidden="true">
              {/* real progress only: measured share if known, else the furthest real step (plus a little inside it); the colours come from this title's art */}
              <GlassLoader size={150} label="Preparing" progress={last?.step === 'ready' ? 1 : m.measured ? m.fraction : Math.min(0.97, (activeIdx + 0.4) / (steps.length - 1))} art={artRaw(title.backdrop) ? sizedUrl(artRaw(title.backdrop)!, 96) : undefined} />
            </div>
      )}
      <div className="prepare-card glass">
        <div className="prepare-hero" aria-hidden="true">
          <div className="prepare-halo" />
          <div className="prepare-poster">
            <Art image={title.poster} w={360} />
            <i className="prepare-sheen" />
          </div>
        </div>
        <div className="prepare-body">
        <div className="prepare-head">
          <div className="prepare-headtext">
            <span className="kicker">{kicker}</span>
            <h1 className="prepare-title">{title.title}</h1>
            {episodeLabel && <span className="prepare-ep">{episodeLabel}</span>}
          </div>
        </div>

        <div className="prepare-meter" data-testid="prepare-meter">
          <div
            className={`prepare-bar${noRelease ? ' halted' : m.measured ? '' : ' indeterminate'}`}
            data-estimated="0"
            role="progressbar"
            aria-label={`Preparing ${title.title}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={!noRelease && m.measured ? Math.round(m.fraction * 100) : undefined}
          >
            <span style={noRelease ? { width: 0 } : m.measured ? { width: `${Math.max(2, m.fraction * 100)}%` } : undefined} />
          </div>
          <div className="prepare-numbers">
            {noRelease ? (
              <>
                <span data-testid="prepare-halted">{notOut ? 'Waiting for its release' : `Stopped at “${steps[activeIdx]?.label ?? 'Finding a source'}”`}</span>
                <span data-testid="prepare-eta">{notOut ? 'Nothing to fetch yet' : 'Nothing to wait for right now'}</span>
              </>
            ) : m.measured ? (
              <>
                <span className="prepare-pct" data-testid="prepare-pct">
                  {Math.round(m.fraction * 100)}%
                </span>
                <span>
                  {fmtBytes(m.doneBytes!)} of {fmtBytes(m.sizeBytes!)}
                </span>
                {m.speedBps ? <span>{fmtSpeed(m.speedBps)}</span> : null}
                <span data-testid="prepare-eta">{m.etaSec !== undefined ? `${fmtEta(m.etaSec)} left` : 'working out the time left…'}</span>
              </>
            ) : (
              <>
                <span>
                  Step {Math.min(activeIdx + 1, steps.length)} of {steps.length}
                </span>
                <span data-testid="prepare-eta">{last?.step === 'ready' ? 'Ready' : estimated ? ((live ?? last)?.etaSec !== undefined ? `about ${fmtEta((live ?? last)!.etaSec!)} left` : 'Taking a little longer than usual') : last?.step === 'mounted' || last?.step === 'library' ? 'Almost there' : last?.step === 'found' ? 'Waiting for the first data' : 'No time estimate until a source is found'}</span>
              </>
            )}
            {!noRelease && (
              <span className="prepare-elapsed" data-testid="prepare-elapsed">
                {fmtElapsed(now - startedAt)} elapsed
              </span>
            )}
          </div>
        </div>

        {detail.length > 0 && (
          <dl className="prepare-detail" data-testid="prepare-detail">
            {detail.map((d) => (
              <div key={d.t} data-testid={`prepare-detail-${d.t}`}>
                <dt>{d.k}</dt>
                <dd>{d.v}</dd>
              </div>
            ))}
          </dl>
        )}
        <p className="prepare-msg" data-testid="prepare-msg" role="status" aria-live="polite">
          {cancelling ? 'Stopping and removing partial files. This takes a few seconds.' : last?.message ?? 'Getting started…'}
        </p>
        {notOut && (
          <p className="prepare-msg muted" data-testid="prepare-not-released">
            This isn’t out yet, so there is nothing to fetch. Nothing is wrong: it is kept on your list and fetched automatically once it can be found.
          </p>
        )}
        {noRelease && !notOut && (
          <p className="prepare-msg muted" data-testid="prepare-no-release">
            No working copy of this is available on Usenet right now. Nothing is wrong on your side: we’ll keep checking for new uploads, and you can search again at any time.
          </p>
        )}
        {notice === 'importing' && (
          <p className="prepare-msg muted" data-testid="prepare-importing">
            It is on the NAS and is being added to your library. This takes a few seconds, then it plays.
          </p>
        )}
        {notice === 'try-another' && (
          <p className="prepare-msg muted" data-testid="prepare-try-another-note">
            The copy that was found can’t be used. Another one is already being tried; you can also ask for a different source right now.
          </p>
        )}
        {verdict.state === 'slow' && !noRelease && (
          <p className="prepare-msg muted" data-testid="prepare-verdict" data-state="slow">
            {verdict.reason} You don’t have to wait here: we’ll tell you when it’s ready.
          </p>
        )}
        {verdict.state === 'stuck' && !noRelease && (
          <p className="prepare-msg muted" data-testid="prepare-verdict" data-state="stuck">
            This won’t start on its own soon. Leave it with us: the NAS keeps trying and we’ll tell you the moment it’s ready.
          </p>
        )}

        <ol className="prepare-steps">
          {steps.map((s, i) => {
            const done = i < activeIdx || last?.step === 'ready';
            const at = reachedAt.get(s.step);
            return (
              <li key={s.step} className={done ? 'done' : i === activeIdx ? (noRelease ? 'halted' : 'active') : ''} data-testid={`step-${s.step}`}>
                <span className="step-mark" aria-hidden="true">
                  {done ? <Icon name="check" size={14} /> : null}
                </span>
                <span className="step-label">{s.label}</span>
                {noRelease && i === activeIdx && <span className="step-time">{notOut ? 'not out yet' : 'no copy found'}</span>}
                {!noRelease && at !== undefined && (done || i === activeIdx) && <span className="step-time">{fmtElapsed(at - startedAt)}</span>}
              </li>
            );
          })}
        </ol>

        <FocusSection focusKey="PREP" className="prepare-actions" row>
          {notice === 'try-another' && onRetry && (
            <Focusable className="btn btn-primary" focusKey="PREP-another" onEnter={onRetry} testId="prepare-try-another">
              <Icon name="restart" size={18} /> Try another source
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
          {onCancel && last?.step !== 'ready' && (
            <Focusable
              className="btn"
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
        <p className="muted small">{notOut ? 'You can leave; it is fetched automatically once it is out.' : noRelease ? 'You can leave; the NAS keeps checking for new uploads.' : waiting ? 'You can leave; it keeps preparing on the NAS.' : 'Playback starts automatically. You can leave; it keeps preparing.'}</p>
        </div>
      </div>
    </div>
  );
}
