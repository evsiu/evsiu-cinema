// Settings › Server › Tile changes (admin): what the tile keeper changed on its own (server/src/catalog/tile-keeper.ts), each with Undo,
// and owner changes TMDB suggests, which are only listed. One GET when opened.
import { useEffect, useState } from 'react';
import type { CinemaSource } from '../../../shared/types';
import type { TileLogEntry, TileState } from '../../../shared/catalog/tile-scout';
import { Focusable, FocusSection } from '../nav/spatial';

const WORD: Record<TileLogEntry['action'], string> = { added: 'Added', retired: 'Removed', back: 'Back', undone: 'Undone' };
const when = (at: number) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

export function TilesSection({ source }: { source: CinemaSource }) {
  const [state, setState] = useState<TileState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    source.getTiles?.().then((s) => live && setState(s), () => undefined);
    return () => void (live = false);
  }, [source]);
  if (!source.getTiles) return null;
  if (!state) return <p className="muted" data-testid="tiles-loading">Checking tiles…</p>;
  // Undo is offered on the newest entry of a tile that is still in that state
  const current = new Set([...state.added.map((t) => `added:${t.id}`), ...state.retired.map((id) => `retired:${id}`)]);
  const seen = new Set<string>();
  const rows = state.log.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true)));
  const undo = async (id: string) => {
    if (!source.undoTile) return;
    setBusy(id);
    try {
      setState(await source.undoTile(id));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div data-testid="tiles-section">
      {!rows.length && !state.drift.length && <p className="muted" data-testid="tiles-none">No tile changes yet. Tiles are checked once a day.</p>}
      {rows.length > 0 && (
        <FocusSection focusKey="SET-tiles" className="settings-list">
          {rows.map((e, i) => {
            const canUndo = current.has(`${e.action}:${e.id}`);
            return (
              <Focusable key={e.id} className="setting" focusKey={`SET-tile-${i}`} testId={`tile-change-${e.id}`} onEnter={canUndo ? () => void undo(e.id) : undefined} label={`${WORD[e.action]} ${e.label}${canUndo ? '. Select to undo' : ''}`}>
                <span>{WORD[e.action]} {e.label}{e.why ? <span className="muted"> · {e.why}</span> : null}</span>
                <span className="setting-val">{canUndo ? (busy === e.id ? 'Undoing…' : 'Undo') : when(e.at)}</span>
              </Focusable>
            );
          })}
        </FocusSection>
      )}
      {state.drift.length > 0 && (
        <div data-testid="tiles-drift">
          {state.drift.map((d) => (
            <p key={d.id} className="muted">{d.label}: TMDB says {d.tmdb}, the app says {d.catalog}.</p>
          ))}
        </div>
      )}
    </div>
  );
}
