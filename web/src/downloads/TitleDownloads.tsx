// The Download controls of a title page (movie hero button, per-episode icon button, the show's Download menu) and the in-app
// confirm panel. They sit on the existing device-download engine (downloads/engine.ts + the BFF licence ledger): nothing new on
// the server, nothing on the NAS. Normal watching never needs any of this (Up Next is already warm); this is the long-term,
// "save it on this device" path. Hidden on Kids profiles and guests (canDownloadProfile).
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_DOWNLOAD_QUALITY, DOWNLOAD_QUALITY, type DownloadQuality } from '../../../shared/downloads';
import type { CinemaSource, Episode, TitleDetail } from '../../../shared/types';
import { useApp } from '../app/context';
import { Icon } from '../components/Icon';
import { Modal } from '../components/ui';
import { Focusable, FocusSection, setFocus, useBackHandler } from '../nav/spatial';
import { checkPlan, fmtSize, planDownload, stateFor, summarize, type DlScope, type DlState, type Storage } from './plan';
import { deviceId, deviceName, ensureServiceWorker, getEngine } from './index';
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

/** save the targets one after another (a season is never fetched in parallel); stops on the profile limit */
export async function startDownloads(source: CinemaSource, t: TitleDetail, targets: { episodeId?: string }[], quality: DownloadQuality, toast: (m: string, k?: 'ok' | 'err' | 'info') => void): Promise<void> {
  // show "downloading" at once; the service worker may take a moment to register
  for (const x of targets) setPending(pkey(t.id, x.episodeId), true);
  const e = getEngine(source);
  await ensureServiceWorker();
  toast(targets.length > 1 ? `Downloading ${targets.length} episodes…` : `Downloading ${t.title}…`, 'info');
  let failed = 0;
  let stop = false;
  for (const x of targets) {
    const k = pkey(t.id, x.episodeId);
    if (stop) {
      setPending(k, false);
      continue;
    }
    try {
      await e.start({ titleId: t.id, episodeId: x.episodeId, quality, deviceId: deviceId(), deviceName: deviceName(), kind: t.kind, poster: t.poster?.kind === 'url' ? t.poster.url : undefined });
    } catch (err) {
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
  else if (!stop) toast(`${failed} couldn’t be downloaded — tap the icon to retry`, 'err');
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
  const { source, toast } = useApp();
  const { items } = useDownloads();
  const pend = usePending();
  const [scope, setScope] = useState<DlScope | null>(null);
  const stateOf = useCallback((ep?: string) => stateFor(items, t.id, ep, pend), [items, t.id, pend]);
  const retry = useCallback(
    (ep?: string) => {
      const s = stateFor(items, t.id, ep, pend);
      void (async () => {
        if (s.kind === 'failed') await getEngine(source).remove(s.id);
        await startDownloads(source, t, [{ episodeId: ep }], DEFAULT_DOWNLOAD_QUALITY, toast);
      })();
    },
    [items, t, pend, source, toast],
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
  const label = s.kind === 'done' ? 'Downloaded' : s.kind === 'working' ? `Downloading ${pct(s.progress)}` : s.kind === 'failed' ? 'Retry download' : 'Download';
  return (
    <Focusable
      className={`btn btn-pill dl-btn dl-${s.kind}`}
      focusKey="TITLE-download"
      testId="title-download"
      label={s.kind === 'done' ? 'Downloaded to this device. Open to remove it' : s.kind === 'failed' ? `Download failed: ${s.error}. Retry` : s.kind === 'working' ? 'Downloading, open to cancel' : 'Download to this device'}
      onEnter={() => (s.kind === 'failed' ? d.retry() : d.open({ kind: 'movie' }))}
      {...(gate?.props ?? {})}
    >
      {s.kind === 'working' ? <Ring value={s.progress} /> : <Icon name={s.kind === 'done' ? 'check' : s.kind === 'failed' ? 'restart' : 'download'} size={20} />}
      <span className="dl-label">{label}</span>
    </Focusable>
  );
}

/** one episode's icon button, under its tile */
export function DlEpisodeButton({ e, gated }: { e: Episode; gated?: boolean }) {
  const d = useDl();
  if (!d || gated || e.availability.state !== 'ready') return null;
  const s = d.stateOf(e.id);
  const name = `Episode ${e.number}`;
  return (
    <Focusable
      className={`btn btn-circle dl-ep dl-${s.kind}`}
      testId={`ep-download-${e.season}-${e.number}`}
      label={s.kind === 'done' ? `${name} downloaded. Open to remove it` : s.kind === 'working' ? `${name} downloading ${pct(s.progress)}` : s.kind === 'failed' ? `${name} download failed. Retry` : `Download ${name}`}
      onEnter={() => (s.kind === 'failed' ? d.retry(e.id) : d.open({ kind: 'episode', episodeId: e.id }))}
    >
      {s.kind === 'working' ? <Ring value={s.progress} size={20} /> : <Icon name={s.kind === 'done' ? 'check' : s.kind === 'failed' ? 'restart' : 'download'} size={20} />}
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
  const cur = t.seasons!.find((s) => s.number === season) ?? t.seasons![0]!;
  const sum = (scope: DlScope) => {
    const ids = planDownload(t, scope, 'standard').targets.map((x) => x.episodeId);
    return summarize(ids.map((id) => d.stateOf(id)));
  };
  const curSum = sum({ kind: 'season', season: cur.number });
  const allSum = sum({ kind: 'all' });
  const anySaved = allSum.done + allSum.working > 0;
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
          setTimeout(() => setFocus('DLMENU-season'), 30);
        }}
      >
        <Icon name="download" size={20} />
        <span className="dl-label">Download</span>
        <Icon name="chevronDown" size={18} />
      </Focusable>
      {open && (
        <FocusSection focusKey="DLMENU" className="dl-menu glass" testId="dl-menu-list" boundary>
          <Focusable focusKey="DLMENU-season" className="season-opt" testId="dl-menu-season" onEnter={() => pick({ kind: 'season', season: cur.number })}>
            <span>
              Download {cur.name}
              {curSum.done ? <small className="muted"> · {curSum.done} of {curSum.total} saved</small> : null}
            </span>
            <Icon name="download" size={18} />
          </Focusable>
          {t.seasons!.length > 1 && (
            <Focusable focusKey="DLMENU-all" className="season-opt" testId="dl-menu-all" onEnter={() => pick({ kind: 'all' })}>
              <span>Download all {t.seasons!.length} seasons</span>
              <Icon name="download" size={18} />
            </Focusable>
          )}
          {anySaved && (
            <Focusable focusKey="DLMENU-remove" className="season-opt danger" testId="dl-menu-remove" onEnter={() => pick({ kind: 'all', manage: true })}>
              <span>Manage downloads · {allSum.done + allSum.working} saved</span>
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
  const { source, toast } = useApp();
  const { t, items } = ctl;
  const [q, setQ] = useState<DownloadQuality>(saveData() ? 'small' : DEFAULT_DOWNLOAD_QUALITY);
  const [storage, setStorage] = useState<Storage | null | undefined>(undefined);
  useEffect(() => void readStorage().then(setStorage), []);
  const plan = useMemo(() => planDownload(t, scope, q), [t, scope, q]);
  const states = plan.targets.map((x) => ctl.stateOf(x.episodeId));
  const sum = summarize(states);
  const saved = items.filter((d) => d.rec.titleId === t.id && (d.status === 'done' || d.status === 'downloading' || d.status === 'queued' || d.status === 'paused') && (scope.kind === 'episode' ? d.rec.episodeId === scope.episodeId : scope.kind === 'season' ? plan.targets.some((x) => x.episodeId === d.rec.episodeId) : true));
  // a saved film / episode, the menu's "Manage downloads" row, or a season that is already all saved opens the manage view; anything else is the confirm
  const showManage = scope.kind === 'movie' || scope.kind === 'episode' ? saved.length > 0 : (scope.kind === 'all' && !!scope.manage) || (plan.targets.length > 0 && sum.done + sum.working === plan.targets.length);
  const todo = plan.targets.filter((_, i) => states[i]!.kind === 'none' || states[i]!.kind === 'failed');
  const todoBytes = todo.reduce((n, x) => n + x.bytes, 0);
  const verdict = checkPlan({ ...plan, targets: todo, bytes: todoBytes }, storage ?? null, items.filter((d) => d.status !== 'error').length);
  const title = scope.kind === 'movie' || scope.kind === 'episode' ? `Download ${t.title}` : scope.kind === 'season' ? `Download ${t.seasons?.find((s) => s.number === scope.season)?.name ?? 'season'}` : `Download all of ${t.title}`;
  const go = () => {
    onClose();
    void startDownloads(source, t, todo, q, toast);
  };
  const remove = async () => {
    const e = getEngine(source);
    const mine = saved.length ? saved : items.filter((d) => d.rec.titleId === t.id);
    onClose();
    for (const d of mine) await e.remove(d.rec.id);
    toast(mine.length > 1 ? `${mine.length} downloads removed` : 'Download removed', 'ok');
  };
  const free = storage ? Math.max(0, storage.quota - storage.used) : undefined;
  return (
    <Modal open onClose={onClose} title={showManage ? (sum.working ? 'Downloading' : 'Downloaded') + ` · ${t.title}` : title} focusKey="DL-SHEET" className="dl-panel">
      {showManage ? (
        <>
          <p className="dl-note muted" data-testid="dl-manage-note">
            {sum.working ? `${sum.working} still downloading, ${sum.done} saved on this device.` : `${saved.length} saved on this device.`} Each copy stops working 14 days after you save it, or 48 hours after you start watching. Nothing is kept on the NAS.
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
          <p className="dl-note muted">Saved on this device only, to watch without Wi-Fi. It stops working 14 days after you save it, or 48 hours after you start watching — nothing is kept on the NAS.</p>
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
              <dt>Free on this device</dt>
              <dd data-testid="dl-free">{free === undefined ? (storage === undefined ? '…' : 'unknown') : fmtSize(free)}</dd>
            </div>
          </dl>
          {(plan.notOnNas > 0 || plan.notOut > 0) && (
            <p className="dl-note muted" data-testid="dl-skipped">
              {[plan.notOnNas ? `${plan.notOnNas} not on the NAS yet` : '', plan.notOut ? `${plan.notOut} not out yet` : ''].filter(Boolean).join(' · ')} — left out; nothing is requested.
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
            <Focusable className={`btn btn-pill btn-primary${verdict.ok ? '' : ' disabled'}`} onEnter={() => verdict.ok && go()} testId="dl-start" label={verdict.ok ? 'Start download' : 'Not possible: ' + verdict.message}>
              <Icon name="download" size={18} /> {scope.kind === 'season' || scope.kind === 'all' ? `Download ${todo.length} ${todo.length === 1 ? 'episode' : 'episodes'}` : 'Download'}
            </Focusable>
          </FocusSection>
        </>
      )}
    </Modal>
  );
}
