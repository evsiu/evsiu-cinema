// A search field that belongs to ONE page: it narrows what that page already shows (channels, My List, a collection),
// or hands the query to the full Search page limited to this page's kind of thing (`scope`). Web / phone: a glass field;
// TV: a capsule that opens the device keyboard when pressed.
import { useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Focusable } from '../nav/spatial';
import { Icon } from './Icon';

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
}

export function PageFind({ value, onChange, placeholder, focusKey = 'PAGE-FIND', testId = 'page-find', scope, global }: PageFindProps) {
  const input = useRef<HTMLInputElement>(null);
  const nav = useNavigate();
  return (
    <Focusable as="div" focusKey={focusKey} className="page-find glass" onEnter={() => input.current?.focus()} testId={`${testId}-field`} label={placeholder}>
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
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (scope || global) && value.trim()) nav(`/search?q=${encodeURIComponent(value.trim())}${scope ? `&in=${scope}` : ''}`);
          else if (e.key === 'Escape') (onChange(''), input.current?.blur());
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

/** the words of a query must all appear in the text */
export function matchesAll(q: string, text: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const t = text.toLowerCase();
  return words.every((w) => t.includes(w));
}
