// zk-manage: Settings > Storage on the NAS > Manage storage (admin profiles only; the section is not rendered for anyone else, and the BFF refuses
// it too). Lists what the media app keeps on the NAS (films, and shows with their downloaded episodes) with size, age and last watched; sort and
// filter; select one or many; Delete asks the server for a PREVIEW first (exactly which titles, how much space, what is skipped, whether the arrs'
// Recycle Bin keeps the files) and only then, with its one-time token, deletes. This chunk is loaded when the panel opens (React.lazy).
import '../styles/manage-storage.css';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '../app/context';
import { Focusable, FocusSection } from '../nav/spatial';
import { Modal } from '../components/ui';
import type { ManageDeleteView, ManageItem, ManageView } from '../../../shared/types';
import { fadeSwap } from '../nav/pageFade';

const fmtBytes = (n: number) => (n >= 1e12 ? `${(n / 1e12).toFixed(1)} TB` : n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(0, Math.round(n / 1e6))} MB`);
const ago = (iso: string | null, never = 'never'): string => {
  if (!iso) return never;
  const d = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d < 60 ? `${d} days ago` : `${Math.round(d / 30)} months ago`;
};

type SortKey = 'size' | 'added' | 'watched' | 'name';
type FilterKey = 'all' | 'movie' | 'series' | 'replay' | 'idle' | 'free';
const SORTS: { k: SortKey; label: string }[] = [{ k: 'size', label: 'Size' }, { k: 'added', label: 'Added' }, { k: 'watched', label: 'Last watched' }, { k: 'name', label: 'Name' }];
const FILTERS: { k: FilterKey; label: string }[] = [{ k: 'all', label: 'All' }, { k: 'movie', label: 'Films' }, { k: 'series', label: 'Shows' }, { k: 'replay', label: 'Sports' }, { k: 'idle', label: 'Not watched in 30 days' }, { k: 'free', label: 'Free to delete' }];
const SHOWN = 200;

const time = (iso: string | null) => (iso ? Date.parse(iso) : 0);

export default function ManageStorage({ onClose, onClearAll }: { onClose: () => void; onClearAll?: () => void }) {
  const { source, toast, bump } = useApp();
  const [view, setView] = useState<ManageView | null>(null);
  const [err, setErr] = useState('');
  const [sort, setSort] = useState<SortKey>('size');
  const [filter, setFilter] = useState<FilterKey>('all');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [plan, setPlan] = useState<ManageDeleteView | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    source.manageList!().then(
      (v) => (setView(v), setErr('')),
      (e: Error) => setErr(`Couldn’t read storage — ${e.message || 'try again'}`),
    );
  }, [source]);
  useEffect(load, [load]);

  const shown = useMemo(() => {
    const now = Date.now();
    const f = (view?.items ?? []).filter((i) => (filter === 'movie' ? i.kind === 'movie' : filter === 'series' ? i.kind === 'series' : filter === 'replay' ? i.kind === 'replay' : filter === 'idle' ? !i.lastWatchedAt || now - time(i.lastWatchedAt) > 30 * 86_400_000 : filter === 'free' ? !i.protectedWhy : true));
    const by: Record<SortKey, (a: ManageItem, b: ManageItem) => number> = {
      size: (a, b) => b.sizeBytes - a.sizeBytes,
      added: (a, b) => time(a.addedAt) - time(b.addedAt),
      watched: (a, b) => (time(a.lastWatchedAt) || -1) - (time(b.lastWatchedAt) || -1),
      name: (a, b) => a.title.localeCompare(b.title),
    };
    return [...f].sort(by[sort]);
  }, [view, sort, filter]);
  const visible = shown.slice(0, SHOWN);
  const chosen = (view?.items ?? []).filter((i) => sel.has(i.id));
  const chosenBytes = chosen.reduce((n, i) => n + i.sizeBytes, 0);

  const toggle = (i: ManageItem) =>
    setSel((s) => {
      const n = new Set(s);
      if (n.has(i.id)) n.delete(i.id);
      else if (n.size >= (view?.deleteMax ?? 25)) toast(`Pick at most ${view?.deleteMax ?? 25} titles at a time`, 'info');
      else n.add(i.id);
      return n;
    });
  const ask = async (ids: string[]) => {
    if (busy || !ids.length) return;
    setBusy(true);
    try {
      setPlan(await source.manageDelete!({ ids, dryRun: true }));
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };
  const run = async () => {
    if (!plan?.confirm || busy) return;
    setBusy(true);
    try {
      const r = await source.manageDelete!({ ids: plan.items.map((i) => i.id), confirm: plan.confirm });
      setPlan(null);
      setSel(new Set());
      if (r.held) toast(r.held, 'err');
      else if (r.errors?.length) toast(r.errors[0]!, 'err');
      else toast(`Deleted ${r.done ?? 0} ${r.done === 1 ? 'title' : 'titles'} · freed ${fmtBytes(r.freedBytes ?? 0)}`, 'ok');
      bump();
      load();
    } catch (e) {
      toast((e as Error).message, 'err');
      setPlan(null);
      load();
    } finally {
      setBusy(false);
    }
  };

  const gates = view?.gates;
  return (
    <Modal open onClose={onClose} title="Manage storage" className="manage-modal" focusKey="MANAGE">
      {err && <p className="muted" data-testid="manage-error">{err}</p>}
      {!view && !err && <p className="muted">Reading storage…</p>}
      {view && (
        <>
          <p className="muted" data-testid="manage-summary">
            {view.items.length} {view.items.length === 1 ? 'title' : 'titles'} · {fmtBytes(view.totalBytes)} stored
            {view.outsideRoots ? ` · ${view.outsideRoots} personal ${view.outsideRoots === 1 ? 'item' : 'items'} are never listed` : ''}. {view.retentionNote}
          </p>
          <FocusSection focusKey="MANAGE-TOOLS" className="mg-tools" row>
            <span className="mg-lab muted">Sort</span>
            {SORTS.map((s) => (
              <Focusable key={s.k} className="btn btn-pill btn-sm" selected={sort === s.k} onEnter={() => setSort(s.k)} testId={`mg-sort-${s.k}`}>
                {s.label}
              </Focusable>
            ))}
          </FocusSection>
          <FocusSection focusKey="MANAGE-FILTERS" className="mg-tools" row>
            <span className="mg-lab muted">Show</span>
            {FILTERS.filter((s) => s.k !== 'replay' || (view?.items ?? []).some((i) => i.kind === 'replay')).map((s) => (
              <Focusable key={s.k} className="btn btn-pill btn-sm" selected={filter === s.k} onEnter={() => fadeSwap(() => setFilter(s.k))} testId={`mg-filter-${s.k}`}>
                {s.label}
              </Focusable>
            ))}
          </FocusSection>
          <FocusSection focusKey="MANAGE-LIST" className="mg-list" testId="manage-list">
            {visible.length === 0 && <p className="muted">Nothing matches.</p>}
            {visible.map((i) => (
              <div className="mg-line" key={i.id}>
                <Focusable
                  as="div"
                  role="checkbox"
                  className={`mg-row${sel.has(i.id) ? ' is-sel' : ''}${i.protectedWhy ? ' is-kept' : ''}`}
                  selected={sel.has(i.id)}
                  label={`${i.title}, ${fmtBytes(i.sizeBytes)}${i.protectedWhy ? `, kept: ${i.protectedWhy}` : sel.has(i.id) ? ', selected' : ''}`}
                  unavailable={i.protectedWhy ? `Kept: ${i.protectedWhy}` : undefined}
                  onBlocked={() => toast(`${i.title} is kept: ${i.protectedWhy}`, 'info')}
                  onEnter={() => toggle(i)}
                  testId="mg-item"
                >
                  <span className="mg-box" aria-hidden="true">{sel.has(i.id) ? '✓' : ''}</span>
                  <span className="mg-main">
                    <span className="mg-name">{i.title}</span>
                    <span className="mg-meta">
                      {i.kind === 'movie' ? 'Film' : i.kind === 'replay' ? `Sports replay${i.league ? ` · ${i.league}` : ''}` : `Show · ${i.files} ${i.files === 1 ? 'episode' : 'episodes'}`} · added {ago(i.addedAt, 'long ago')} · watched {ago(i.lastWatchedAt)}
                      {i.protectedWhy ? ` · kept: ${i.protectedWhy}` : ''}
                    </span>
                  </span>
                  <span className="mg-size">{fmtBytes(i.sizeBytes)}</span>
                </Focusable>
                {!i.protectedWhy && (
                  <Focusable className="btn btn-pill btn-sm btn-danger" label={`Delete ${i.title} (${fmtBytes(i.sizeBytes)})`} onEnter={() => void ask([i.id])} testId="mg-delete-one">
                    Delete
                  </Focusable>
                )}
              </div>
            ))}
            {shown.length > SHOWN && <p className="muted small">{shown.length - SHOWN} more: narrow the list with a filter.</p>}
          </FocusSection>
          <FocusSection focusKey="MANAGE-ACT" className="modal-actions mg-act" row>
            <Focusable className="btn btn-pill" onEnter={() => setSel(new Set(shown.filter((i) => !i.protectedWhy).slice(0, view.deleteMax).map((i) => i.id)))} testId="mg-select-all">
              Select shown
            </Focusable>
            <Focusable className="btn btn-pill" onEnter={() => setSel(new Set())} testId="mg-select-none">
              Clear selection
            </Focusable>
            <Focusable className="btn btn-pill btn-danger" unavailable={chosen.length ? undefined : 'Select at least one title'} onBlocked={() => toast('Select at least one title first', 'info')} onEnter={() => void ask(chosen.map((i) => i.id))} testId="mg-delete">
              {chosen.length ? `Delete ${chosen.length} · ${fmtBytes(chosenBytes)}` : 'Delete selected'}
            </Focusable>
            <Focusable className="btn btn-pill" onEnter={onClose} testId="mg-close">
              Done
            </Focusable>
          </FocusSection>
          <h3 className="mg-h">Everything downloaded</h3>
          <FocusSection focusKey="MANAGE-FULL" className="settings-list">
            <Focusable
              className="setting"
              testId="mg-clearall"
              unavailable={gates?.canDelete ? undefined : `Off on the server: set ${gates?.missing.join(' and ') ?? 'FULL_CLEAR_DELETE=on'} and restart`}
              onBlocked={() => toast(`Clear all downloaded media is off on the server. To allow it, set ${gates?.missing.join(' and ') ?? 'FULL_CLEAR_DELETE=on'} and restart.`, 'info')}
              onEnter={() => onClearAll?.()}
            >
              <span>Clear all downloaded media</span>
              <span className="setting-val">{gates?.canDelete ? 'Count first' : 'Off — needs FULL_CLEAR_DELETE=on'}</span>
            </Focusable>
          </FocusSection>
          {view.caches.length > 0 && (
            <>
              <h3 className="mg-h">Caches (read-only)</h3>
              <ul className="mg-caches" data-testid="manage-caches">
                {view.caches.map((c) => (
                  <li key={c.label}>
                    <span>{c.label}</span>
                    <span className="mg-meta">{c.note}</span>
                    <span className="mg-size">{fmtBytes(c.bytes)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
      <Modal open={!!plan} onClose={() => setPlan(null)} title={plan ? `Delete ${plan.items.length} ${plan.items.length === 1 ? 'title' : 'titles'}?` : ''} focusKey="MANAGE-CONFIRM" className="manage-confirm">
        {plan && (
          <>
            {plan.items.length === 0 ? (
              <p className="muted" data-testid="manage-nothing">Nothing can be deleted from this selection.</p>
            ) : (
              <>
                <p className="muted" data-testid="manage-confirm-text">
                  {fmtBytes(plan.totalBytes)} will be deleted, along with their Radarr / Sonarr entries. {plan.recycle.recoverable ? `Recoverable: the files go to the Recycle Bin${plan.recycle.days ? ` for ${plan.recycle.days} days` : ''}.` : 'This cannot be undone from here (no Recycle Bin is set). The titles can be requested again; everyone’s place in them is kept.'}
                </p>
                <ul className="mg-plan" data-testid="manage-plan">
                  {plan.items.slice(0, 8).map((i) => (
                    <li key={i.id}>
                      <span>{i.title}</span>
                      <span className="mg-size">{fmtBytes(i.sizeBytes)}</span>
                    </li>
                  ))}
                  {plan.items.length > 8 && <li className="muted">…and {plan.items.length - 8} more</li>}
                </ul>
              </>
            )}
            {plan.skipped.length > 0 && (
              <p className="muted small" data-testid="manage-skipped">
                Left alone: {plan.skipped.map((x) => `${x.title} (${x.why})`).join(', ')}
              </p>
            )}
          </>
        )}
        <FocusSection focusKey="MANAGE-CONFIRM-ACT" className="modal-actions" row>
          <Focusable className="btn btn-pill" onEnter={() => setPlan(null)} testId="mg-keep">
            Keep
          </Focusable>
          {plan && plan.items.length > 0 && (
            <Focusable className="btn btn-pill btn-danger" onEnter={() => void run()} testId="mg-confirm">
              {busy ? 'Deleting…' : `Delete ${plan.items.length} · ${fmtBytes(plan.totalBytes)}`}
            </Focusable>
          )}
        </FocusSection>
      </Modal>
    </Modal>
  );
}
