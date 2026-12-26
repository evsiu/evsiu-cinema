// The Download controls of a title page (movie hero button, per-episode icon button, the show's Download menu) and the in-app
// confirm panel. They sit on the device-download engine (downloads/engine.ts + the BFF licence ledger). Normal watching never
// needs any of this (Up Next is already warm); this is the long-term, "save it on this device" path. Every season and every
// aired episode can be saved: one that is not on the NAS yet is fetched there first (the normal on-demand path, one ahead of
// the copy being saved), then the NAS lets it go by its own retention rules. Hidden on Kids profiles and guests (canDownloadProfile).
import { useNavigate } from 'react-router-dom';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_DOWNLOAD_POLICY, DOWNLOAD_QUALITY, defaultQualityFor, expiryLine, type DownloadQuality } from '../../../shared/downloads';
import type { CinemaSource, Episode, Settings, TitleDetail } from '../../../shared/types';
import { useApp } from '../app/context';
import { isTvLayout } from '../app/layout';
import { Icon } from '../components/Icon';
import { MORE_KEY } from '../components/TitleMenu';
import { Modal } from '../components/ui';
import { Focusable, FocusSection, setFocus, useBackHandler } from '../nav/spatial';
import { checkPlan, fmtSize, planDownload, smallerThatFits, stateFor, storageReserve, summarize, type DlScope, type DlState, type DlTarget, type Storage } from './plan';
import { DOWNLOADS_USED, ensureServiceWorker, getEngine, getQueue, iosTabNotInstalled, isPhone, readStorage, requestPersist, supportsDownloads } from './index';
import { keepDownloads } from './keeper';
import { queueKey, type QueueItem, type QueuePhase } from './queue';
import { OutOfSpaceError } from './engine';
import { useDownloads } from './ui';
import type { LocalDownload } from './store';

/** what is waiting or being fetched for this device (downloads/queue.ts), live */
export function useQueue(): { items: QueueItem[]; phases: ReadonlyMap<string, QueuePhase> } {
  const { source } = useApp();
  const on = supportsDownloads(source);
  const read = useCallback(() => (on ? { items: getQueue(source).items(), phases: getQueue(source).phases() } : { items: [], phases: new Map<string, QueuePhase>() }), [source, on]);
  const [snap, setSnap] = useState(read);
  useEffect(() => {
    if (!on) return;
    const f = () => setSnap(read());
    f();
    return getQueue(source).subscribe(f);
  }, [source, on, read]);
  return snap;
}

const saveData = (): boolean => !!(navigator as unknown as { connection?: { saveData?: boolean } }).connection?.saveData;


/** the profile's expiry choice (Settings › Downloads), or the server default */
export const expiryOf = (st: Pick<Settings, 'downloadKeepDays' | 'downloadAfterPlayHours'>): { keepDays: number; afterPlayHours: number } => ({
  keepDays: st.downloadKeepDays ?? DEFAULT_DOWNLOAD_POLICY.unstartedDays,
  afterPlayHours: st.downloadAfterPlayHours ?? DEFAULT_DOWNLOAD_POLICY.afterPlayHours,
});

/** the sizes offered here. The TV app's own saver has only been proven on the re-encoded copies, so Original is for browsers */
const QUALITIES = Object.keys(DOWNLOAD_QUALITY) as DownloadQuality[];

/** the quality a Download starts on for this device */
export const deviceQuality = (): DownloadQuality => defaultQualityFor({ phone: isPhone(), saveData: saveData() });

/** this device in the viewer's words: "out of space" on a TV was read as the server's drive being full (a friend, 26 Dec 2026) */
export const thisDevice = (): string => (isTvLayout() ? 'this TV' : isPhone() ? 'this phone' : 'this device');
const FULL = (): string => `${thisDevice().replace('t', 'T')}’s storage is full, not the server’s.`;
const spaceMsg = (): string => `${FULL()} The download is paused.`;

/** save the targets one after another (a season is never saved in parallel; the next one's fetch runs while the current one saves).
 *  The list outlives the page: closing the app only pauses it. Resolves when all of them are saved, failed or cancelled. */
export async function startDownloads(source: CinemaSource, t: TitleDetail, targets: Pick<DlTarget, 'episodeId' | 'fetch' | 'label'>[], quality: DownloadQuality, toast: (m: string, k?: 'ok' | 'err' | 'info') => void, expiry = expiryOf({})): Promise<void> {
  if (!targets.length) return;
  try {
    localStorage.setItem(DOWNLOADS_USED, '1');
  } catch {
    /* storage blocked */
  }
  void ensureServiceWorker();
  void requestPersist();
  void keepDownloads(source);
  toast(targets.length > 1 ? `Downloading ${targets.length} episodes…` : `Downloading ${t.title}…`, 'info');
  const out = await getQueue(source).add(targets.map((x) => ({
    key: queueKey(t.id, x.episodeId), title: { id: t.id, title: t.title, kind: t.kind, availability: t.availability }, episodeId: x.episodeId, label: x.episodeId ? x.label : undefined,
    quality, ...expiry, poster: t.poster?.kind === 'url' ? t.poster.url : undefined, fetch: x.fetch, profile: source.currentProfile()?.id,
  })));
  const failed = out.filter((o) => o.kind === 'failed');
  const done = out.filter((o) => o.kind === 'done').length;
  if (failed.some((o) => o.space)) toast(spaceMsg(), 'err');
  else if (failed.length) toast(targets.length === 1 || /at a time/i.test(failed[0]!.message) ? failed[0]!.message : `${failed.length} couldn’t be downloaded. Tap the icon to retry`, 'err');
  else if (done === out.length) toast(targets.length > 1 ? 'Downloads ready' : `${t.title} is ready to watch offline`, 'ok');
}

/** carry on with a paused copy (out of space, the app closed, no connection) from where it stopped */
export async function resumeDownload(source: CinemaSource, id: string, toast: (m: string, k?: 'ok' | 'err' | 'info') => void): Promise<void> {
  try {
    await ensureServiceWorker();
    const l = await getEngine(source).resume(id);
    if (l?.status === 'done') toast(`${l.rec.title} is ready to watch offline`, 'ok');
  } catch (err) {
    toast(err instanceof OutOfSpaceError ? spaceMsg() : (err as Error).message || 'Couldn’t carry on with that download', 'err');
  }
}

// ---- context ----
interface Ctl {
  t: TitleDetail;
  items: LocalDownload[];
  stateOf: (episodeId?: string) => DlState;
  season: number;
  open: (scope: DlScope) => void;
  /** a show on a TV: the seasons to choose from, as a sheet (opened from the "..." menu) */
  openSheet: () => void;
  /** Play the film, or this episode, instead */
  play?: (episodeId?: string) => void;
  retry: (episodeId?: string) => void;
}
const Ctx = createContext<Ctl | null>(null);
export const useDl = (): Ctl | null => useContext(Ctx);

export function DlProvider({ t, enabled, season, play, children }: { t: TitleDetail; enabled: boolean; season: number; play?: Ctl['play']; children: ReactNode }) {
  if (!enabled) return <>{children}</>;
  return (
    <DlHost t={t} season={season} play={play}>
      {children}
    </DlHost>
  );
}

function DlHost({ t, season, play, children }: { t: TitleDetail; season: number; play?: Ctl['play']; children: ReactNode }) {
  const { source, toast, settings } = useApp();
  const { items } = useDownloads();
  const { phases: pend } = useQueue();
  const [scope, setScope] = useState<DlScope | null>(null);
  const [sheet, setSheet] = useState(false);
  const stateOf = useCallback((ep?: string) => stateFor(items, t.id, ep, pend), [items, t.id, pend]);
  const retry = useCallback(
    (ep?: string) => {
      const s = stateFor(items, t.id, ep, pend);
      if (s.kind === 'paused') return void resumeDownload(source, s.id, toast);
      void (async () => {
        // the pieces it already has are kept, unless its licence is gone: then it starts over
        if (s.kind === 'failed') {
          const l = await getEngine(source).resume(s.id).catch(() => undefined);
          if (l && l.status !== 'error') return void (l.status === 'done' && toast(`${l.rec.title} is ready to watch offline`, 'ok'));
          await getEngine(source).remove(s.id);
        }
        const target = planDownload(t, ep ? { kind: 'episode', episodeId: ep } : { kind: 'movie' }, 'standard').targets[0];
        await startDownloads(source, t, [{ episodeId: ep, fetch: target?.fetch, label: target?.label ?? '' }], deviceQuality(), toast, expiryOf(settings));
      })();
    },
    [items, t, pend, source, toast, settings],
  );
  // a remote is never left without a highlight: the "..." row that opened a sheet, or the button of a removed copy, may be gone by now
  const used = useRef(false);
  useEffect(() => {
    if (scope || sheet) used.current = true;
    if (scope || sheet || !used.current || !isTvLayout()) return;
    const k = setTimeout(() => !document.querySelector('[data-focused="true"]') && setFocus(MORE_KEY), 80);
    return () => clearTimeout(k);
  }, [scope, sheet, items]);
  const ctl = useMemo<Ctl>(() => ({ t, items, stateOf, season, open: setScope, openSheet: () => setSheet(true), play, retry }), [t, items, stateOf, season, play, retry]);
  return (
    <Ctx.Provider value={ctl}>
      {children}
      <Modal open={sheet} onClose={() => setSheet(false)} title={`Download to ${thisDevice()}`} focusKey="DLMENU" preferred={`DLMENU-s${season}`}>
        <div className="dl-sheet" data-testid="dl-menu-list"><SeasonList ctl={ctl} onPick={(x) => (setSheet(false), setScope(x))} /></div>
      </Modal>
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
  // a TV: Download waits in the "..." menu (DlMenuRow), so Play is the obvious choice; the button is here once there is a copy to look after
  if (s.kind === 'none' && isTvLayout()) return null;
  const label = s.kind === 'done' ? 'Downloaded' : s.kind === 'working' ? (s.phase === 'preparing' ? 'Preparing' : s.phase === 'waiting' ? 'Waiting' : `Downloading ${pct(s.progress)}`) : s.kind === 'paused' ? `Paused ${pct(s.progress)}` : s.kind === 'failed' ? 'Download failed' : 'Download';
  return (
    <Focusable
      className={`btn btn-pill dl-btn dl-${s.kind}`}
      focusKey="TITLE-download"
      testId="title-download"
      label={s.kind === 'done' ? 'Downloaded to this device. Open to remove it' : s.kind === 'failed' ? `Download failed: ${s.error}. Open to try again or remove it` : s.kind === 'working' ? 'Downloading, open to cancel' : s.kind === 'paused' ? `Paused${s.space ? ', out of space' : ''}. Open to resume or remove it` : 'Download to this device'}
      onEnter={() => d.open({ kind: 'movie' })}
      {...(gate?.props ?? {})}
    >
      {s.kind === 'working' ? <Ring value={s.progress} /> : <Icon name={s.kind === 'done' ? 'check' : s.kind === 'failed' ? 'restart' : s.kind === 'paused' ? 'pause' : 'download'} size={20} />}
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
      label={s.kind === 'done' ? `${name} downloaded. Open to remove it` : s.kind === 'working' ? (s.phase === 'preparing' ? `${name} is being prepared. Open to cancel` : s.phase === 'waiting' ? `${name} is waiting its turn. Open to cancel` : `${name} downloading ${pct(s.progress)}. Open to cancel`) : s.kind === 'paused' ? `${name} paused${s.space ? ', out of space' : ''}. Open to resume or remove it` : s.kind === 'failed' ? `${name} download failed. Open to try again or remove it` : `Download ${name}`}
      onEnter={() => d.open({ kind: 'episode', episodeId: e.id })}
    >
      {s.kind === 'working' ? <Ring value={s.progress} size={20} /> : <Icon name={s.kind === 'done' ? 'check' : s.kind === 'failed' ? 'restart' : s.kind === 'paused' ? 'pause' : 'download'} size={20} />}
    </Focusable>
  );
}

/** every season that has an aired episode, each with what is saved of it ("3 of 10 saved") */
function seasonRows(d: Ctl) {
  const sum = (scope: DlScope) => summarize(planDownload(d.t, scope, 'standard').targets.map((x) => d.stateOf(x.episodeId)));
  return { rows: (d.t.seasons ?? []).map((x) => ({ x, sum: sum({ kind: 'season', season: x.number }) })).filter((r) => r.sum.total > 0), allSum: sum({ kind: 'all' }) };
}
const firstRow = (rows: ReturnType<typeof seasonRows>['rows'], season: number) => rows.find((r) => r.x.number === season)?.x.number ?? rows[0]?.x.number;

function SeasonList({ ctl, onPick: pick }: { ctl: Ctl; onPick: (scope: DlScope) => void }) {
  const { rows, allSum } = seasonRows(ctl);
  const anySaved = allSum.done + allSum.working + allSum.paused > 0;
  return (
    <>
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
    </>
  );
}

/** a TV's "..." menu: Download, where it saves to and how big it is */
export function DlMenuRow({ onPick, gated }: { onPick: () => void; gated?: boolean }) {
  const d = useDl();
  if (!d || gated || !isTvLayout()) return null;
  const film = d.t.kind === 'movie';
  if (film ? d.stateOf().kind !== 'none' : !seasonRows(d).rows.length) return null;
  const bytes = film ? planDownload(d.t, { kind: 'movie' }, deviceQuality()).bytes : 0;
  const note = `Saves to ${thisDevice()}${bytes ? ` · ${fmtSize(bytes)}` : ''}`;
  return (
    <Focusable className="tmenu-row" label={`Download. ${note}`} testId="menu-download" onEnter={() => {
      onPick();
      if (film) d.open({ kind: 'movie' });
      else d.openSheet();
    }}>
      <span>
        Download
        <small className="tmenu-where">{note}</small>
      </span>
      <Icon name="download" size={20} />
    </Focusable>
  );
}

/** the show page's Download menu: "Download season N" and "Download all" live only here */
export function DlShowMenu() {
  const d = useDl();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const phone = isPhone();
  useBackHandler(() => (setOpen(false), setFocus('DLMENU-btn'), true), open && !phone);
  useEffect(() => {
    if (!open || phone) return;
    const away = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open, phone]);
  if (!d || d.t.kind !== 'show' || !d.t.seasons?.length) return null;
  const { season } = d;
  const { rows, allSum } = seasonRows(d);
  if (isTvLayout() && !(allSum.done + allSum.working + allSum.paused + allSum.failed)) return null; // (as DlMovieButton)
  const first = firstRow(rows, season);
  const pick = (scope: DlScope) => {
    setOpen(false);
    d.open(scope);
  };
  const aria = allSum.working ? `Downloading ${allSum.working} episodes` : allSum.done ? `${allSum.done} episodes downloaded` : 'Download';
  const list = <SeasonList ctl={d} onPick={pick} />;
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
      {/* a phone: a sheet from the bottom (the menu was wider than the screen); elsewhere a menu under the button */}
      {phone ? (
        <Modal open={open} onClose={() => setOpen(false)} title="Download" focusKey="DLMENU" preferred={first !== undefined ? `DLMENU-s${first}` : 'DLMENU-all'}>
          <div className="dl-sheet" data-testid="dl-menu-list">{list}</div>
        </Modal>
      ) : (
        open && (
          <FocusSection focusKey="DLMENU" className="dl-menu glass" testId="dl-menu-list" boundary>
            {list}
          </FocusSection>
        )
      )}
    </div>
  );
}

// ---- the confirm / manage panel ----
function DownloadPanel({ ctl, scope, onClose }: { ctl: Ctl; scope: DlScope; onClose: () => void }) {
  const { source, toast, settings } = useApp();
  const nav = useNavigate();
  const { t, items } = ctl;
  const expiry = expiryOf(settings);
  const [q, setQ] = useState<DownloadQuality>(deviceQuality);
  const [storage, setStorage] = useState<Storage | null | undefined>(undefined);
  useEffect(() => void readStorage().then(setStorage), []);
  const plan = useMemo(() => planDownload(t, scope, q), [t, scope, q]);
  const states = plan.targets.map((x) => ctl.stateOf(x.episodeId));
  const sum = summarize(states);
  // one film / episode that stopped part-way (out of space, no connection, a failure): carry on with it, or remove it
  const one = scope.kind === 'movie' || scope.kind === 'episode' ? states[0] : undefined;
  const stopped = one?.kind === 'paused' || one?.kind === 'failed' ? one : undefined;
  const saved = items.filter((d) => stopped?.id === d.rec.id || d.rec.titleId === t.id && (d.status === 'done' || d.status === 'downloading' || d.status === 'queued' || d.status === 'paused') && (scope.kind === 'episode' ? d.rec.episodeId === scope.episodeId : scope.kind === 'season' ? plan.targets.some((x) => x.episodeId === d.rec.episodeId) : true));
  // a saved film / episode, the menu's "Manage downloads" row, or a season that is already all saved opens the manage view; anything else is the confirm
  const showManage = scope.kind === 'movie' || scope.kind === 'episode' ? saved.length > 0 || sum.working > 0 : (scope.kind === 'all' && !!scope.manage) || (plan.targets.length > 0 && sum.done + sum.working + sum.paused === plan.targets.length);
  const todo = plan.targets.filter((_, i) => states[i]!.kind === 'none' || states[i]!.kind === 'failed');
  const todoBytes = todo.reduce((n, x) => n + x.bytes, 0);
  const todoPlan = { ...plan, targets: todo, bytes: todoBytes };
  const verdict = checkPlan(todoPlan, storage ?? null, items.filter((d) => d.status !== 'error').length, undefined, thisDevice());
  // out of space: one offer of a smaller size that would fit (never switched by itself)
  const smaller = !verdict.ok && verdict.code === 'space' ? smallerThatFits(todoPlan, q, storage ?? null) : null;
  const fetchFirst = todo.filter((x) => x.fetch).length;
  const title = scope.kind === 'movie' || scope.kind === 'episode' ? `Download ${t.title}` : scope.kind === 'season' ? `Download ${t.seasons?.find((s) => s.number === scope.season)?.name ?? 'season'}` : `Download all of ${t.title}`;
  const go = (quality: DownloadQuality = q) => {
    onClose();
    void startDownloads(source, t, todo, quality, toast, expiry);
  };
  const canPlay = !!ctl.play && (scope.kind === 'movie' || scope.kind === 'episode');
  const playBtn = (
    <Focusable className="btn btn-pill" onEnter={() => (onClose(), ctl.play?.(scope.kind === 'episode' ? scope.episodeId : undefined))} testId="dl-play">
      <Icon name="play" size={18} /> Play
    </Focusable>
  );
  const remove = async () => {
    const e = getEngine(source);
    const mine = saved;
    const keys = plan.targets.filter((_, i) => states[i]!.kind === 'working').map((x) => queueKey(t.id, x.episodeId));
    onClose();
    // the waiting ones first, so the next episode doesn't start while this one is being removed
    const waiting = keys.length - mine.filter((d) => d.status === 'downloading' || d.status === 'queued').length;
    if (keys.length) await getQueue(source).cancel(keys);
    await Promise.all(mine.map((d) => e.remove(d.rec.id)));
    toast(sum.working ? (waiting + mine.length > 1 ? 'Downloads cancelled' : 'Download cancelled') : mine.length > 1 ? `${mine.length} downloads removed` : 'Download removed', 'ok');
  };
  // what downloads may still use: the browser's figure less the reserve this app always leaves free (the same number the guard uses)
  const free = storage ? Math.max(0, storage.quota - storage.used - storageReserve(storage.quota)) : undefined;
  return (
    <Modal open onClose={onClose} title={showManage ? (sum.working ? 'Downloading' : stopped ? (stopped.kind === 'paused' ? 'Paused' : 'Download failed') : 'Downloaded') + ` · ${t.title}` : title} focusKey="DL-SHEET" className="dl-panel">
      {showManage ? (
        <>
          <p className="dl-note muted" data-testid="dl-manage-note">
            {stopped ? (stopped.kind === 'failed' ? stopped.error : stopped.space ? `${FULL()} Play it without downloading, or remove the download.` : `Stopped at ${pct(stopped.progress)}.`) : <>
            {sum.working ? `${sum.working} still downloading, ${sum.done} saved on ${thisDevice()}.` : sum.paused ? `${sum.paused} paused, ${sum.done} saved on ${thisDevice()}.` : `${saved.length} saved on ${thisDevice()}.`} {expiryLine(saved[0]?.rec.keepDays ?? expiry.keepDays, saved[0]?.rec.afterPlayHours ?? expiry.afterPlayHours)}
            </>}
          </p>
          <FocusSection focusKey="DL-ACT" className="modal-actions" row>
            {stopped?.kind === 'paused' && stopped.space && canPlay ? playBtn : (
              <Focusable className="btn btn-pill" onEnter={onClose} testId="dl-cancel">
                Close
              </Focusable>
            )}
            {stopped && (
              <Focusable className="btn btn-pill" focusKey="DL-resume" onEnter={() => (onClose(), ctl.retry(scope.kind === 'episode' ? scope.episodeId : undefined))} testId="dl-resume">
                <Icon name={stopped.kind === 'paused' ? 'download' : 'restart'} size={18} /> {stopped.kind === 'paused' ? 'Resume download' : 'Try again'}
              </Focusable>
            )}
            <Focusable className="btn btn-pill dl-danger" onEnter={() => void remove()} testId="dl-remove">
              <Icon name="trash" size={18} /> {sum.working ? 'Cancel and remove' : 'Remove download'}
            </Focusable>
          </FocusSection>
        </>
      ) : (
        <>
          <p className="dl-note" data-testid="dl-where">Saves a copy on {thisDevice()}, to watch without the internet. To just watch, press Play.</p>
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
              <dt>Free on {thisDevice()}</dt>
              <dd data-testid="dl-free">{free === undefined ? (storage === undefined ? '…' : 'unknown') : fmtSize(free)}</dd>
            </div>
          </dl>
          {(fetchFirst > 0 || plan.notOut > 0) && (
            <p className="dl-note muted" data-testid="dl-skipped">
              {[fetchFirst ? `${fetchFirst} ${fetchFirst === 1 ? 'loads' : 'load'} first` : '', plan.notOut ? `${plan.notOut} not out yet` : ''].filter(Boolean).join(' · ')}
            </p>
          )}
          {iosTabNotInstalled() && (
            <p className="dl-note muted" data-testid="dl-ios-tip">
              Add evsiu Media to your Home Screen so Safari keeps your downloads.
            </p>
          )}
          <FocusSection focusKey="DL-Q" className="dl-qualities">
            {QUALITIES.map((k) => (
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
            {!verdict.ok && verdict.code === 'space' && canPlay && playBtn}
            {!verdict.ok && (verdict.code === 'space' || verdict.code === 'limit') && items.length > 0 && (
              <Focusable className="btn btn-pill" onEnter={() => (onClose(), nav('/downloads'))} testId="dl-make-room">
                <Icon name="trash" size={18} /> Remove downloads
              </Focusable>
            )}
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
