// Round 9: search on the main screens, not only in the side panel.
//  - Web / phone: a glass search field in the top bar ("/" or ⌘K / Ctrl+K focuses it) with instant results in a
//    dropdown sheet from the local typeahead index; Enter opens the full Search page for the query.
//  - TV: a "Search" capsule above the hero, reached with Up from the hero's buttons (Hero.tsx), opening the tvOS-style
//    keyboard search.
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { IndexEntry } from '../../../shared/search/local-index';
import { useApp } from '../app/context';
import { prefetchPage } from '../data/pages';
import { typeaheadNow, warmTypeahead } from '../data/typeahead';
import { Icon } from './Icon';

const pathFor = (e: IndexEntry) => (e.kind === 'person' ? `/person/${encodeURIComponent(e.id)}` : e.kind === 'genre' ? `/genre/${encodeURIComponent(e.id)}` : `/title/${e.kind}/${encodeURIComponent(e.id)}`);

export function TopSearch() {
  const { source } = useApp();
  const nav = useNavigate();
  const loc = useLocation();
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(-1);
  const [hits, setHits] = useState<IndexEntry[]>([]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      if ((e.key === '/' && !typing) || (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    const s = q.trim();
    if (!s) return setHits([]);
    const now = typeaheadNow(s, 7);
    if (now) setHits(now);
    else void warmTypeahead(source).then(() => setHits(typeaheadNow(s, 7) ?? []));
    setSel(-1);
  }, [q, source]);
  useEffect(() => setOpen(false), [loc.pathname]);
  if (loc.pathname.startsWith('/search')) return null;

  const go = (path: string) => {
    setOpen(false);
    setQ('');
    input.current?.blur();
    nav(path);
  };
  return (
    <div className={`top-search${open && q ? ' open' : ''}`} data-testid="top-search">
      <label className="top-search-field glass">
        <Icon name="search" size={18} />
        <input
          ref={input}
          value={q}
          placeholder="Search"
          aria-label="Search titles and people"
          data-testid="top-search-input"
          onFocus={() => {
            setOpen(true);
            void warmTypeahead(source);
            prefetchPage(source, '/search', 0);
          }}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') (e.preventDefault(), setSel((x) => Math.min(hits.length - 1, x + 1)));
            else if (e.key === 'ArrowUp') (e.preventDefault(), setSel((x) => Math.max(0, x - 1)));
            else if (e.key === 'Enter' && q.trim()) go(sel >= 0 && hits[sel] ? pathFor(hits[sel]) : `/search?q=${encodeURIComponent(q.trim())}`);
            else if (e.key === 'Escape') (e.stopPropagation(), setQ(''), input.current?.blur());
            e.stopPropagation(); // the D-pad engine must not move focus while typing here
          }}
        />
        <kbd className="top-search-kbd" aria-hidden="true">/</kbd>
      </label>
      {open && q.trim() && (
        <div className="top-search-sheet glass glass-dark" role="listbox" data-testid="top-search-results">
          {hits.map((h, i) => (
            <button key={`${h.kind}:${h.id}`} role="option" aria-selected={i === sel} className={`ts-hit${i === sel ? ' on' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => go(pathFor(h))}>
              <span className="ts-label">{h.label}</span>
              {h.sub && <span className="ts-sub">{h.sub}</span>}
            </button>
          ))}
          <button className={`ts-hit ts-all${sel < 0 ? ' on' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => go(`/search?q=${encodeURIComponent(q.trim())}`)} data-testid="top-search-all">
            <Icon name="search" size={16} /> All results for “{q.trim()}”
          </button>
        </div>
      )}
    </div>
  );
}
