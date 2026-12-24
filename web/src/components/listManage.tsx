// zk-manage: tidy the signed-in profile's own Up Next and Recently played lists.
//   · "Manage" on the row header turns the row into a remove mode: OK on a card removes that title from the list (an x badge says so);
//   · "Clear all" asks in an in-app panel (D-pad friendly, no browser confirm()) before it empties the list;
//   · Hold-Select on a card also offers Remove (subtileRegistry);
//   · a removal shows an Undo toast for the 20 s the server waits (a button for a pointer; on a remote Down goes to it, nav/toastKey.ts).
// Edison (10 Dec): a title taken off these rows also leaves the NAS (load / offload): the server waits so Undo can stop it, keeps it when
// another profile is part-way through it, and Play loads it again. Watched marks and resume points are never touched (server/src/catalog/catalog.ts
// scheduleOffload, server/src/pipeline/janitor.ts removeTitle). Look: no red outlines or red chips; a small glass × on each card (manage.css).
import { useCallback, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Focusable, FocusSection } from '../nav/spatial';
import { useApp } from '../app/context';
import { Modal } from './ui';
import type { Row, TitleSummary } from '../../../shared/types';
import { hasFile, markRemoved, removedLine, UNDO_MS, unmarkRemoved } from '../data/removed';

export type ListKind = 'upnext' | 'recent' | 'ready';
export const listKindOf = (row: Row): ListKind | null => (row.id === 'upnext' || row.id === 'continue' ? 'upnext' : row.id === 'recent' ? 'recent' : row.id === 'ready' ? 'ready' : null);
const NAME: Record<ListKind, string> = { upnext: 'Continue Watching', recent: 'Recently played', ready: 'Ready to play' };

export interface ListManage {
  /** the source can remove from this list at all */
  supported: boolean;
  managing: boolean;
  /** removes one title from the list (with an Undo toast) */
  removeItem: (t: TitleSummary) => void;
  /** the header controls (Manage / Clear all / Done) and the confirm panel */
  controls: ReactNode;
}

export function useListManage(row: Row, onChanged?: () => void): ListManage {
  const { source, toast, bump, profile } = useApp();
  const kids = !!profile?.isKids;
  const kind = listKindOf(row);
  const [managing, setManaging] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const live = useRef({ onChanged, row, source, toast, bump, kids });
  live.current = { onChanged, row, source, toast, bump, kids };
  const supported = !!kind && (kind === 'upnext' ? !!source.restoreUpNext : !!source.removeFromRecent && !!source.restoreRecent);
  // one list for removal: whichever of the three it is taken from, the server drops it from all three
  const done = useCallback(() => {
    live.current.bump();
    live.current.onChanged?.();
  }, []);

  const removeItem = useCallback(
    (t: TitleSummary) => {
      const { source: src, toast: say } = live.current;
      if (!kind) return;
      void (async () => {
        try {
          markRemoved(t);
          live.current.bump();
          if (kind === 'upnext') await src.removeFromContinue(t.id);
          else await src.removeFromRecent!(t.id);
        } catch (e) {
          unmarkRemoved(t);
          live.current.bump();
          say(`Couldn’t remove ${t.title} from ${NAME[kind]} — ${(e as Error).message || 'try again'}`, 'err');
          return;
        }
        say(await removedLine(src, live.current.kids, `Removed ${t.title}`, hasFile(t)), 'info', {
          label: 'Undo',
          ms: UNDO_MS,
          run: () => {
            unmarkRemoved(t);
            void (kind === 'upnext' ? src.restoreUpNext!([t.id]) : src.restoreRecent!({ titleIds: [t.id] })).then(done, () => say('Couldn’t undo', 'err'));
          },
        });
        done();
      })();
    },
    [kind, done],
  );

  const clearAll = async () => {
    if (!kind) return;
    setBusy(true);
    const ids = row.items.map((i) => i.title.id);
    for (const i of row.items) markRemoved(i.title);
    try {
      let undo: () => Promise<void>;
      if (kind === 'ready') throw new Error('Remove titles one by one here');
      if (kind === 'upnext') {
        const r = await source.clearUpNext!();
        undo = () => source.restoreUpNext!(r.titleIds);
      } else {
        const r = (await source.clearRecentlyPlayed!()) || {};
        undo = () => source.restoreRecent!({ titleIds: ids, clearedAt: r.prevClearedAt });
      }
      setConfirm(false);
      setManaging(false);
      toast(await removedLine(source, kids, `${NAME[kind]} cleared`, row.items.some((i) => hasFile(i.title))).then((l) => l.replace('The file leaves', 'The files leave')), 'info', { label: 'Undo', ms: UNDO_MS, run: () => void undo().then(done, () => toast('Couldn’t undo', 'err')) });
      done();
    } catch (e) {
      for (const i of row.items) unmarkRemoved(i.title);
      toast(`Couldn’t clear ${NAME[kind]} — ${(e as Error).message || 'try again'}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  const can = supported && kind !== 'ready' && (kind === 'upnext' ? !!source.clearUpNext : !!source.clearRecentlyPlayed);
  const controls = !kind || !supported ? null : (
    <span className="row-manage" data-testid={`manage-bar-${kind}`}>
      {!managing ? (
        <Focusable className="btn btn-pill btn-sm" onEnter={() => setManaging(true)} testId={`manage-${kind}`} label={`Manage ${NAME[kind]}`}>
          Manage
        </Focusable>
      ) : (
        <>
          {can && (
            <Focusable className="btn btn-pill btn-sm" onEnter={() => setConfirm(true)} testId={`manage-clear-${kind}`} label={`Clear all of ${NAME[kind]}`}>
              Clear all
            </Focusable>
          )}
          <Focusable className="btn btn-pill btn-sm" onEnter={() => setManaging(false)} testId={`manage-done-${kind}`} label="Done managing">
            Done
          </Focusable>
        </>
      )}
      <Modal open={confirm} onClose={() => setConfirm(false)} title={`Clear ${NAME[kind]}?`} focusKey={`CLEAR-${kind.toUpperCase()}`} className="manage-confirm list-confirm">
        <p className="muted" data-testid={`clear-text-${kind}`}>
          {`${row.items.length} ${row.items.length === 1 ? 'title leaves' : 'titles leave'} this row. Play one to load it again; your place is kept.`}
        </p>
        <FocusSection focusKey={`CLEAR-${kind.toUpperCase()}-ACT`} className="modal-actions" row>
          <Focusable className="btn btn-pill" onEnter={() => setConfirm(false)} testId={`clear-keep-${kind}`}>
            Cancel
          </Focusable>
          <Focusable className="btn btn-pill btn-danger" onEnter={() => void (busy ? undefined : clearAll())} testId={`clear-confirm-${kind}`}>
            {busy ? 'Clearing…' : 'Clear all'}
          </Focusable>
        </FocusSection>
      </Modal>
    </span>
  );
  return { supported, managing: supported && managing, removeItem, controls };
}
