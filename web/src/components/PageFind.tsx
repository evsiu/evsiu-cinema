// A search field that belongs to ONE page: it narrows what that page already shows (channels, My List, a collection),
// or hands the query to the full Search page limited to this page's kind of thing (`scope`). Nothing waits for Enter:
// when the page has nothing that matches (scope / global set), the full Search opens by itself once typing pauses, with
// the words carried over and the field still taking keys. Web / phone: a glass field; TV: a capsule that opens the device
// keyboard, or (tvOpens) the Search page's own grid keyboard: the Fire TV system keyboard covers the screen and only hands
// the text back on Done, which read as "search needs Enter".
import { useEffect, useRef } from 'react';
import { isTvLayout } from '../app/layout';
import { useNavigate } from 'react-router-dom';
import { Focusable } from '../nav/spatial';
import { Icon } from './Icon';
import { matchesAll } from './pagefind-match';
export { matchesAll };

export interface PageFindProps {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  focusKey?: string;
  testId?: string;
  /** Enter opens the full Search page for the query, limited to this scope (movie | show | live) */
  scope?: 'movie' | 'show' | 'live';
  /** Enter opens the full Search page (no scope) — for pages with no list of their own to narrow */
  global?: boolean;
  /** how long typing must pause before the full Search opens by itself (scope / global set). 0: at once (a field with no list of its own) */
  jumpAfterMs?: number;
  /** TV: pressing the field opens the Search page (its grid keyboard) limited to this, instead of the device keyboard */
  tvOpens?: 'movie' | 'show' | 'live' | 'all';
}

const searchUrl = (q: string, scope?: string) => `/search?q=${encodeURIComponent(q)}${scope && scope !== 'all' ? `&in=${scope}` : ''}`;

export function PageFind({ value, onChange, placeholder, focusKey = 'PAGE-FIND', testId = 'page-find', scope, global, jumpAfterMs = 600, tvOpens }: PageFindProps) {
  const input = useRef<HTMLInputElement>(null);
  const nav = useNavigate();
  const q = value.trim();
  // only words typed here, on this visit, jump: coming Back to the page with its old words must not bounce to Search again
  const typed = useRef(false);
  const jumped = useRef(false);
  const go = (replace?: boolean) => nav(searchUrl(q, scope), { replace, state: { typing: true } });
  const jump = typed.current && q && (scope || global);
  useEffect(() => {
    if (!jump) return;
    // letters typed while the Search page is still loading update that same history entry (one Back returns here)
    const t = setTimeout(() => {
      go(jumped.current);
      jumped.current = true;
    }, jumpAfterMs);
    return () => clearTimeout(t);
  }, [jump, q, scope, jumpAfterMs]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = () => (tvOpens && isTvLayout() ? nav(searchUrl('', tvOpens)) : input.current?.focus());
  return (
    <Focusable as="div" focusKey={focusKey} className="page-find glass" onEnter={open} testId={`${testId}-field`} label={placeholder}>
      <Icon name="search" size={18} />
      <input
        ref={input}
        type="search"
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        data-testid={testId}
        autoComplete="off"
        enterKeyHint="search"
        onChange={(e) => ((typed.current = true), onChange(e.target.value))}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (scope || global) && q) go();
          else if (e.key === 'Escape') (onChange(''), input.current?.blur());
          // Up / Down leave the field and take the ring with them (Left / Right move the caret)
          else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') return input.current?.blur();
          e.stopPropagation(); // typing: the D-pad engine must not move focus
        }}
      />
      {value && (
        <button type="button" className="page-find-clear" aria-label="Clear" onMouseDown={(e) => e.preventDefault()} onClick={() => onChange('')}>
          ×
        </button>
      )}
    </Focusable>
  );
}

