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

/** lower-case, accents folded, punctuation read as a space: "Amélie" = "amelie", "spider-man" = "spider man" */
export const fold = (x: string): string =>
  x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9\u0400-\u04ff\u3040-\u30ff\u4e00-\u9fff]+/g, ' ').trim();

/** every word of the query starts a word of the text (so "spid" finds "Spider-Man", "man spider" too), accents and punctuation ignored */
export function matchesAll(q: string, text: string): boolean {
  const words = fold(q).split(' ').filter(Boolean);
  if (!words.length) return true;
  const t = ` ${fold(text)}`;
  return words.every((w) => t.includes(` ${w}`));
}
