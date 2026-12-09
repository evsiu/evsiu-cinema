// The Download controls of a title page (movie hero button, per-episode icon button, the show's Download menu) and the in-app
// confirm panel. They sit on the device-download engine (downloads/engine.ts + the BFF licence ledger). Normal watching never
// needs any of this (Up Next is already warm); this is the long-term, "save it on this device" path. Every season and every
// aired episode can be saved: one that is not on the NAS yet is fetched there first (the normal on-demand path, one ahead of
// the copy being saved), then the NAS lets it go by its own retention rules. Hidden on Kids profiles and guests (canDownloadProfile).
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_DOWNLOAD_POLICY, DOWNLOAD_QUALITY, defaultQualityFor, expiryLine, type DownloadQuality } from '../../../shared/downloads';
import type { CinemaSource, Episode, Settings, TitleDetail } from '../../../shared/types';
import { useApp } from '../app/context';
import { Icon } from '../components/Icon';
import { Modal } from '../components/ui';
import { Focusable, FocusSection, setFocus, useBackHandler } from '../nav/spatial';
import { checkPlan, fmtSize, planDownload, smallerThatFits, stateFor, storageReserve, summarize, type DlScope, type DlState, type DlTarget, type Storage } from './plan';
import { deviceId, deviceName, ensureServiceWorker, getEngine, iosTabNotInstalled, isPhone, requestPersist } from './index';
import { OutOfSpaceError } from './engine';
import { useDownloads } from './ui';
import type { LocalDownload } from './store';

// ---- what was started a moment ago (the engine has no row until the licence call returns) ----
const pending = new Set<string>();
const pendingSubs = new Set<() => void>();
const pkey = (titleId: string, ep?: string) => `${titleId}|${ep ?? ''}`;
const setPending = (k: string, on: boolean) => {
  if (on) pending.add(k);
  else pending.delete(k);
  pendingSubs.forEach((f) => f());
};
function usePending(): ReadonlySet<string> {
  const [snap, setSnap] = useState<ReadonlySet<string>>(() => new Set(pending));
  useEffect(() => {
    const f = () => setSnap(new Set(pending));
    pendingSubs.add(f);
    f();
    return () => void pendingSubs.delete(f);
  }, []);
  return snap;
}

const saveData = (): boolean => !!(navigator as unknown as { connection?: { saveData?: boolean } }).connection?.saveData;

async function readStorage(): Promise<Storage | null> {
  try {
    const e = await (navigator as unknown as { storage?: { estimate?: () => Promise<{ usage?: number; quota?: number }> } }).storage?.estimate?.();
    return e && e.quota ? { used: e.usage ?? 0, quota: e.quota } : null;
  } catch {
    return null;
  }
}

/** the profile's expiry choice (Settings › Downloads), or the server default */
export const expiryOf = (st: Pick<Settings, 'downloadKeepDays' | 'downloadAfterPlayHours'>): { keepDays: number; afterPlayHours: number } => ({
  keepDays: st.downloadKeepDays ?? DEFAULT_DOWNLOAD_POLICY.unstartedDays,
  afterPlayHours: st.downloadAfterPlayHours ?? DEFAULT_DOWNLOAD_POLICY.afterPlayHours,
});

/** the quality a Download starts on for this device */
export const deviceQuality = (): DownloadQuality => defaultQualityFor({ phone: isPhone(), saveData: saveData() });

const SPACE_MSG = 'Out of space on this device. The download is paused: free up some space, then tap it to carry on.';

/** fetch one film / episode onto the NAS (the normal on-demand path) and resolve once it can be played */
function fetchToNas(source: CinemaSource, t: TitleDetail, episodeId?: string): Promise<void> {
  return new Promise((res, rej) => {
    let cancel: (() => void) | null = null;
    let settled = false;
    cancel = source.prepare(t, (ev) => {
      if (settled) return;
      if (ev.step === 'ready') (settled = true), cancel?.(), res();
      else if (ev.step === 'failed') (settled = true), cancel?.(), rej(new Error(ev.message || 'Couldn’t find a copy to download'));
    }, { episodeId, lane: 'now' });
    if (settled) cancel();
  });
}

/** save the targets one after another (a season is never saved in parallel; the next one's NAS fetch runs while the current
 *  one saves); stops on the profile limit or when the device runs out of space */
export async function startDownloads(source: CinemaSource, t: TitleDetail, targets: Pick<DlTarget, 'episodeId' | 'fetch'>[], quality: DownloadQuality, toast: (m: string, k?: 'ok' | 'err' | 'info') => void, expiry = expiryOf({})): Promise<void> {
  // show "downloading" at once; the service worker may take a moment to register
  for (const x of targets) setPending(pkey(t.id, x.episodeId), true);
  const e = getEngine(source);
  await ensureServiceWorker();
  void requestPersist();
  toast(targets.length > 1 ? `Downloading ${targets.length} episodes…` : `Downloading ${t.title}…`, 'info');
  const fetches = new Map<number, Promise<void>>();
  const fetchAt = (i: number): Promise<void> => {
    const x = targets[i];
    if (!x?.fetch) return Promise.resolve();
    let p = fetches.get(i);
    if (!p) {
      p = fetchToNas(source, t, x.episodeId);
      p.catch(() => undefined);
      fetches.set(i, p);
    }
    return p;
  };
  let failed = 0;
  let stop = false;
  for (let i = 0; i < targets.length; i++) {
    const x = targets[i]!;
    const k = pkey(t.id, x.episodeId);
    if (stop) {
      setPending(k, false);
      continue;
    }
    try {
      await fetchAt(i);
      void fetchAt(i + 1);
      await e.start({ titleId: t.id, episodeId: x.episodeId, quality, deviceId: deviceId(), deviceName: deviceName(), kind: t.kind, poster: t.poster?.kind === 'url' ? t.poster.url : undefined, ...expiry });
    } catch (err) {
      if (err instanceof OutOfSpaceError) {
        toast(SPACE_MSG, 'err');
        stop = true;
        failed++;
        continue;
      }
      const m = (err as Error).message || '';
      if (!/already downloaded/i.test(m)) {
        failed++;
        if (/at a time/i.test(m) || targets.length === 1) {
          toast(m || 'Couldn’t download that', 'err');
          stop = true;
        }
      }
    } finally {
      setPending(k, false);
    }
  }
  if (!failed) toast(targets.length > 1 ? 'Downloads ready' : `${t.title} is ready to watch offline`, 'ok');
  else if (!stop) toast(`${failed} couldn’t be downloaded. Tap the icon to retry`, 'err');
}

/** carry on with a paused copy (out of space, the app closed, no connection) from where it stopped */
export async function resumeDownload(source: CinemaSource, id: string, toast: (m: string, k?: 'ok' | 'err' | 'info') => void): Promise<void> {
  try {
    await ensureServiceWorker();
    const l = await getEngine(source).resume(id);
    if (l?.status === 'done') toast(`${l.rec.title} is ready to watch offline`, 'ok');
  } catch (err) {
    toast(err instanceof OutOfSpaceError ? SPACE_MSG : (err as Error).message || 'Couldn’t carry on with that download', 'err');
  }
}

// ---- context ----
interface Ctl {
  t: TitleDetail;
  items: LocalDownload[];
  stateOf: (episodeId?: string) => DlState;
  season: number;
  open: (scope: DlScope) => void;
  retry: (episodeId?: string) => void;
}
const Ctx = createContext<Ctl | null>(null);
export const useDl = (): Ctl | null => useContext(Ctx);

export function DlProvider({ t, enabled, season, children }: { t: TitleDetail; enabled: boolean; season: number; children: ReactNode }) {
  if (!enabled) return <>{children}</>;
  return (
    <DlHost t={t} season={season}>
      {children}
    </DlHost>
  );
}

function DlHost({ t, season, children }: { t: TitleDetail; season: number; children: ReactNode }) {
  const { source, toast, settings } = useApp();
  const { items } = useDownloads();
  const pend = usePending();
  const [scope, setScope] = useState<DlScope | null>(null);
  const stateOf = useCallback((ep?: string) => stateFor(items, t.id, ep, pend), [items, t.id, pend]);
  const retry = useCallback(
    (ep?: string) => {
      const s = stateFor(items, t.id, ep, pend);
      if (s.kind === 'paused') return void resumeDownload(source, s.id, toast);
      void (async () => {
        if (s.kind === 'failed') await getEngine(source).remove(s.id);
        const target = planDownload(t, ep ? { kind: 'episode', episodeId: ep } : { kind: 'movie' }, 'standard').targets[0];
        await startDownloads(source, t, [{ episodeId: ep, fetch: target?.fetch }], deviceQuality(), toast, expiryOf(settings));
      })();
    },
    [items, t, pend, source, toast, settings],
  );
  const ctl = useMemo<Ctl>(() => ({ t, items, stateOf, season, open: setScope, retry }), [t, items, stateOf, season, retry]);
  return (
    <Ctx.Provider value={ctl}>
      {children}
      {scope && <DownloadPanel ctl={ctl} scope={scope} onClose={() => setScope(null)} />}
    </Ctx.Provider>
  );
}

// ---- small pieces ----
/** progress ring: plain SVG, one circle (cheap on a TV; the swarm loader stays the only spinner) */
function Ring({ value, size = 22 }: { value: number; size?: number }) {
  const r = 9;
  const c = 2 * Math.PI * r;
  return (
    <svg className="dl-ring" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" data-testid="dl-ring">
      <circle cx="12" cy="12" r={r} className="dl-ring-bg" />
      <circle cx="12" cy="12" r={r} className="dl-ring-fg" strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0.03, Math.min(1, value)))} transform="rotate(-90 12 12)" />
    </svg>
  );
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

/** the movie page's Download button (secondary, beside Play / My List) */
export function DlMovieButton({ gate }: { gate?: { props?: object; label?: string } }) {
  const d = useDl();
  if (!d || d.t.kind !== 'movie') return null;
  const s = d.stateOf();
  const label = s.kind === 'done' ? 'Downloaded' : s.kind === 'working' ? `Downloading ${pct(s.progress)}` : s.kind === 'paused' ? `Paused ${pct(s.progress)}` : s.kind === 'failed' ? 'Retry download' : 'Download';
  return (
    <Focusable
      className={`btn btn-pill dl-btn dl-${s.kind}`}
      focusKey="TITLE-download"
      testId="title-download"
      label={s.kind === 'done' ? 'Downloaded to this device. Open to remove it' : s.kind === 'failed' ? `Download failed: ${s.error}. Retry` : s.kind === 'working' ? 'Downloading, open to cancel' : s.kind === 'paused' ? (s.space ? 'Paused, out of space. Resume' : 'Paused. Resume') : 'Download to this device'}
      onEnter={() => (s.kind === 'failed' || s.kind === 'paused' ? d.retry() : d.open({ kind: 'movie' }))}
      {...(gate?.props ?? {})}
    >
      {s.kind === 'working' ? <Ring value={s.progress} /> : <Icon name={s.kind === 'done' ? 'check' : s.kind === 'failed' ? 'restart' : s.kind === 'paused' ? 'play' : 'download'} size={20} />}
      <span className="dl-label">{label}</span>
    </Focusable>
  );
}

/** one episode's icon button, under its tile */
export function DlEpisodeButton({ e, gated }: { e: Episode; gated?: boolean }) {
  const d = useDl();
  // every aired episode: one that is not on the NAS yet is fetched there first
  if (!d || gated || e.availability.state === 'unavailable') return null;
  const s = d.stateOf(e.id);
  const name = `Episode ${e.number}`;
  return (
    <Focusable
      className={`btn btn-circle dl-ep dl-${s.kind}`}
      testId={`ep-download-${e.season}-${e.number}`}
      label={s.kind === 'done' ? `${name} downloaded. Open to remove it` : s.kind === 'working' ? `${name} downloading ${pct(s.progress)}` : s.kind === 'paused' ? `${name} paused${s.space ? ', out of space' : ''}. Resume` : s.kind === 'failed' ? `${name} download failed. Retry` : `Download ${name}`}
      onEnter={() => (s.kind === 'failed' || s.kind === 'paused' ? d.retry(e.id) : d.open({ kind: 'episode', episodeId: e.id }))}
    >
      {s.kind === 'working' ? <Ring value={s.progress} size={20} /> : <Icon name={s.kind === 'done' ? 'check' : s.kind === 'failed' ? 'restart' : s.kind === 'paused' ? 'play' : 'download'} size={20} />}
    </Focusable>
  );
}

/** the show page's Download menu: "Download season N" and "Download all" live only here */
export function DlShowMenu() {
  const d = useDl();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useBackHandler(() => (setOpen(false), setFocus('DLMENU-btn'), true), open);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  if (!d || d.t.kind !== 'show' || !d.t.seasons?.length) return null;
  const { t, season } = d;
  const seasons = t.seasons!;
  const sum = (scope: DlScope) => {
    const ids = planDownload(t, scope, 'standard').targets.map((x) => x.episodeId);
    return summarize(ids.map((id) => d.stateOf(id)));
  };
  // every season that has an aired episode, each with what is saved of it ("3 of 10 saved")
  const rows = seasons.map((x) => ({ x, sum: sum({ kind: 'season', season: x.number }) })).filter((r) => r.sum.total > 0);
  const allSum = sum({ kind: 'all' });
  const anySaved = allSum.done + allSum.working + allSum.paused > 0;
  const first = rows.find((r) => r.x.number === season)?.x.number ?? rows[0]?.x.number;
  const pick = (scope: DlScope) => {
    setOpen(false);
    d.open(scope);
  };
  const aria = allSum.working ? `Downloading ${allSum.working} episodes` : allSum.done ? `${allSum.done} episodes downloaded` : 'Download';
  return (
    <div className="dl-menu-wrap" ref={wrap}>
      <Focusable
        className={`btn btn-pill dl-btn dl-menu-btn${open ? ' open' : ''}${allSum.working ? ' dl-working' : ''}`}
        focusKey="DLMENU-btn"
        testId="dl-menu"
        label={`Download menu. ${aria}`}
        onEnter={() => {
          setOpen((o) => !o);
          setTimeout(() => setFocus(first !== undefined ? `DLMENU-s${first}` : 'DLMENU-all'), 30);
        }}
      >
        <Icon name="download" size={20} />
        <span className="dl-label">Download</span>
        <Icon name="chevronDown" size={18} />
      </Focusable>
      {open && (
        <FocusSection focusKey="DLMENU" className="dl-menu glass" testId="dl-menu-list" boundary>
          {rows.map(({ x, sum: sm }) => (
            <Focusable key={x.number} focusKey={`DLMENU-s${x.number}`} className="season-opt" testId={`dl-menu-season-${x.number}`} onEnter={() => pick({ kind: 'season', season: x.number })}>
              <span>
                {x.name}
                {sm.done ? <small className="muted"> · {sm.done === sm.total ? 'saved' : `${sm.done} of ${sm.total} saved`}</small> : null}
              </span>
              <Icon name={sm.total && sm.done === sm.total ? 'check' : 'download'} size={18} />
            </Focusable>
          ))}
          {rows.length > 1 && (
            <Focusable focusKey="DLMENU-all" className="season-opt" testId="dl-menu-all" onEnter={() => pick({ kind: 'all' })}>
              <span>All {rows.length} seasons</span>
              <Icon name="download" size={18} />
            </Focusable>
          )}
          {anySaved && (
            <Focusable focusKey="DLMENU-remove" className="season-opt danger" testId="dl-menu-remove" onEnter={() => pick({ kind: 'all', manage: true })}>
              <span>Manage downloads · {allSum.done + allSum.working + allSum.paused} saved</span>
              <Icon name="trash" size={18} />
            </Focusable>
          )}
        </FocusSection>
      )}
    </div>
  );
}

// ---- the confirm / manage panel ----
function DownloadPanel({ ctl, scope, onClose }: { ctl: Ctl; scope: DlScope; onClose: () => void }) {
  const { source, toast, settings } = useApp();
  const { t, items } = ctl;
  const expiry = expiryOf(settings);
  const [q, setQ] = useState<DownloadQuality>(deviceQuality);
  const [storage, setStorage] = useState<Storage | null | undefined>(undefined);
  useEffect(() => void readStorage().then(setStorage), []);
  const plan = useMemo(() => planDownload(t, scope, q), [t, scope, q]);
  const states = plan.targets.map((x) => ctl.stateOf(x.episodeId));
  const sum = summarize(states);
  const saved = items.filter((d) => d.rec.titleId === t.id && (d.status === 'done' || d.status === 'downloading' || d.status === 'queued' || d.status === 'paused') && (scope.kind === 'episode' ? d.rec.episodeId === scope.episodeId : scope.kind === 'season' ? plan.targets.some((x) => x.episodeId === d.rec.episodeId) : true));
  // a saved film / episode, the menu's "Manage downloads" row, or a season that is already all saved opens the manage view; anything else is the confirm
  const showManage = scope.kind === 'movie' || scope.kind === 'episode' ? saved.length > 0 : (scope.kind === 'all' && !!scope.manage) || (plan.targets.length > 0 && sum.done + sum.working + sum.paused === plan.targets.length);
  const todo = plan.targets.filter((_, i) => states[i]!.kind === 'none' || states[i]!.kind === 'failed');
  const todoBytes = todo.reduce((n, x) => n + x.bytes, 0);
  const todoPlan = { ...plan, targets: todo, bytes: todoBytes };
  const verdict = checkPlan(todoPlan, storage ?? null, items.filter((d) => d.status !== 'error').length);
  // out of space: one offer of a smaller size that would fit (never switched by itself)
  const smaller = !verdict.ok && verdict.code === 'space' ? smallerThatFits(todoPlan, q, storage ?? null) : null;
  const fetchFirst = todo.filter((x) => x.fetch).length;
  const title = scope.kind === 'movie' || scope.kind === 'episode' ? `Download ${t.title}` : scope.kind === 'season' ? `Download ${t.seasons?.find((s) => s.number === scope.season)?.name ?? 'season'}` : `Download all of ${t.title}`;
  const go = (quality: DownloadQuality = q) => {
    onClose();
    void startDownloads(source, t, todo, quality, toast, expiry);
  };
  const remove = async () => {
    const e = getEngine(source);
    const mine = saved.length ? saved : items.filter((d) => d.rec.titleId === t.id);
    onClose();
    for (const d of mine) await e.remove(d.rec.id);
    toast(mine.length > 1 ? `${mine.length} downloads removed` : 'Download removed', 'ok');
  };
  // what downloads may still use: the browser's figure less the reserve this app always leaves free (the same number the guard uses)
  const free = storage ? Math.max(0, storage.quota - storage.used - storageReserve(storage.quota)) : undefined;
  return (
    <Modal open onClose={onClose} title={showManage ? (sum.working ? 'Downloading' : 'Downloaded') + ` · ${t.title}` : title} focusKey="DL-SHEET" className="dl-panel">
      {showManage ? (
        <>
          <p className="dl-note muted" data-testid="dl-manage-note">
            {sum.working ? `${sum.working} still downloading, ${sum.done} saved on this device.` : sum.paused ? `${sum.paused} paused, ${sum.done} saved on this device.` : `${saved.length} saved on this device.`} {expiryLine(saved[0]?.rec.keepDays ?? expiry.keepDays, saved[0]?.rec.afterPlayHours ?? expiry.afterPlayHours)}
          </p>
          <FocusSection focusKey="DL-ACT" className="modal-actions" row>
            <Focusable className="btn btn-pill" onEnter={onClose} testId="dl-cancel">
              Close
            </Focusable>
            <Focusable className="btn btn-pill dl-danger" onEnter={() => void remove()} testId="dl-remove">
              <Icon name="trash" size={18} /> {sum.working ? 'Cancel and remove' : 'Remove download'}
            </Focusable>
          </FocusSection>
        </>
      ) : (
        <>
          <p className="dl-note muted" data-testid="dl-expiry">{expiryLine(expiry.keepDays, expiry.afterPlayHours)}</p>
          <dl className="dl-facts" data-testid="dl-facts">
            <div>
              <dt>{scope.kind === 'movie' || scope.kind === 'episode' ? 'Saves' : 'Episodes'}</dt>
              <dd data-testid="dl-count">{scope.kind === 'movie' ? '1 film' : `${todo.length} ${todo.length === 1 ? 'episode' : 'episodes'}`}</dd>
            </div>
            <div>
              <dt>About</dt>
              <dd data-testid="dl-size">{fmtSize(todoBytes)}</dd>
            </div>
            <div>
              <dt>Space for downloads</dt>
              <dd data-testid="dl-free">{free === undefined ? (storage === undefined ? '…' : 'unknown') : fmtSize(free)}</dd>
            </div>
          </dl>
          {(fetchFirst > 0 || plan.notOut > 0) && (
            <p className="dl-note muted" data-testid="dl-skipped">
              {[fetchFirst ? `${fetchFirst} ${fetchFirst === 1 ? 'loads' : 'load'} to the NAS first` : '', plan.notOut ? `${plan.notOut} not out yet` : ''].filter(Boolean).join(' · ')}
            </p>
          )}
          {iosTabNotInstalled() && (
            <p className="dl-note muted" data-testid="dl-ios-tip">
              Add evsiu Media to your Home Screen so Safari keeps your downloads.
            </p>
          )}
          <FocusSection focusKey="DL-Q" className="dl-qualities">
            {(Object.keys(DOWNLOAD_QUALITY) as DownloadQuality[]).map((k) => (
              <Focusable key={k} className={`season-opt${q === k ? ' on' : ''}`} selected={q === k} onEnter={() => setQ(k)} testId={`dl-q-${k}`}>
                <span>
                  <strong>{DOWNLOAD_QUALITY[k].label}</strong>
                  <small className="muted"> · {DOWNLOAD_QUALITY[k].blurb}</small>
                </span>
                {q === k && <Icon name="check" size={18} />}
              </Focusable>
            ))}
          </FocusSection>
          {!verdict.ok && (
            <p className="dl-refuse" role="alert" data-testid="dl-refuse">
              {verdict.message}
            </p>
          )}
          <FocusSection focusKey="DL-ACT" className="modal-actions" row>
            <Focusable className="btn btn-pill" onEnter={onClose} testId="dl-cancel">
              Cancel
            </Focusable>
            {smaller && (
              <Focusable className="btn btn-pill" onEnter={() => go(smaller.quality)} testId="dl-smaller" label={`Download at ${DOWNLOAD_QUALITY[smaller.quality].label}, about ${fmtSize(smaller.bytes)}`}>
                Use {DOWNLOAD_QUALITY[smaller.quality].label} · {fmtSize(smaller.bytes)}
              </Focusable>
            )}
            <Focusable className={`btn btn-pill btn-primary${verdict.ok ? '' : ' disabled'}`} onEnter={() => verdict.ok && go()} testId="dl-start" label={verdict.ok ? 'Start download' : 'Not possible: ' + verdict.message}>
              <Icon name="download" size={18} /> {scope.kind === 'season' || scope.kind === 'all' ? `Download ${todo.length} ${todo.length === 1 ? 'episode' : 'episodes'}` : 'Download'}
            </Focusable>
          </FocusSection>
        </>
      )}
    </Modal>
  );
}
