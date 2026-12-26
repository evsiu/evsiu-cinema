// "What goes here?": the list behind Multiview's plus and Swap. Live games first, then favorites, then the other channels, with a box to find one.
import { useEffect, useMemo, useState } from 'react';
import { multiviewIdFor } from '../../../shared/live/guide';
import { orderByNumber } from '../../../shared/live/channelOrder';
import { useApp, useData } from '../app/context';
import { matchesAll } from '../components/PageFind';
import { Modal, Spinner } from '../components/ui';
import { Focusable, getCurrentFocusKey, setFocus } from '../nav/spatial';
import '../styles/pick-list.css';
import { NO_EVENTS } from '../data/none';

interface Choice { id: string; label: string; hint: string }
/** rows drawn at once: a TV with 1,500 channels finds the rest by typing */
const SHOWN = 80;

export function MultiviewPicker({ title, have, onPick, onClose }: { title: string; /** already on screen: left out */ have: string[]; onPick: (id: string) => void; onClose: () => void }) {
  const { source } = useApp();
  const [find, setFind] = useState('');
  const guide = useData(() => source.getLiveGuide({ hours: 6 }), [], 'live:guide:6');
  const events = useData(() => source.getSports(), [], 'mv:events', NO_EVENTS);
  const all = useMemo<Choice[]>(() => {
    const now = Date.now();
    const out = new Map<string, Choice>();
    const onAir = (p: { start: string; end: string }) => Date.parse(p.start) <= now && Date.parse(p.end) > now;
    for (const e of events.data ?? []) {
      const id = e.status === 'live' ? multiviewIdFor(e) : null;
      if (id && !out.has(id)) out.set(id, { id, label: e.title, hint: e.channel ? `Live on ${e.channel.name}` : 'Live now' });
    }
    const rows = orderByNumber(guide.data ?? []).filter((c) => !c.dead).map((c) => ({ c, p: c.programs.find(onAir) }));
    const rank = (r: (typeof rows)[number]) => (r.p?.isSports ? 0 : r.c.favorite ? 1 : 2);
    for (const r of [0, 1, 2].flatMap((k) => rows.filter((x) => rank(x) === k)))
      if (!out.has(r.c.id)) out.set(r.c.id, { id: r.c.id, label: r.p?.isSports ? r.p.title : r.c.name, hint: r.p?.isSports ? `Live on ${r.c.name}` : `${r.c.number}${r.p ? ` · ${r.p.title}` : ''}` });
    return [...out.values()].filter((x) => !have.includes(x.id));
  }, [guide.data, events.data, have]);
  const rows = all.filter((x) => matchesAll(find, `${x.label} ${x.hint}`));
  const loading = !guide.data && !guide.error;
  // the list came after the sheet opened: the cursor waits on the box, and goes to the first choice (unless someone is typing already)
  const ready = !loading && rows.length > 0;
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => getCurrentFocusKey() === 'MVPICK-find' && !(document.activeElement instanceof HTMLInputElement) && setFocus('MVPICK-0'), 90);
    return () => clearTimeout(t);
  }, [ready]);
  return (
    <Modal open onClose={onClose} title={title} focusKey="MVPICK" className="pick-sheet" preferred="MVPICK-0">
      <Focusable as="div" className="mv-find" focusKey="MVPICK-find" onEnter={() => (document.querySelector('.mv-find input') as HTMLElement | null)?.focus()} label="Find a game or channel" testId="mv-find-box">
        <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a game or channel" aria-label="Find a game or channel" data-testid="mv-find" />
      </Focusable>
      {loading ? (
        <Spinner />
      ) : (
        <div className="pick-list" data-scroll="" data-testid="mv-picker">
          {rows.slice(0, SHOWN).map((x, i) => (
            <Focusable key={x.id} focusKey={`MVPICK-${i}`} className="pick-opt" onEnter={() => onPick(x.id)} testId={`mv-choice-${i}`} label={`${x.label}, ${x.hint}`}>
              <span className="pick-label">
                {x.label}
                <small>{x.hint}</small>
              </span>
            </Focusable>
          ))}
          {!rows.length && <p className="muted">{find ? `Nothing on now matches “${find}”.` : 'No channels to add.'}</p>}
          {rows.length > SHOWN && <p className="muted">Type a name to find the rest.</p>}
        </div>
      )}
    </Modal>
  );
}
