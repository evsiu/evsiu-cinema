// A number whose changed digits rise into place (styles/fx.css .fx-d-in). The text is ordinary text in the DOM, so find-in-page, copy,
// screen readers and the spoiler-free checks see exactly the value; nothing animates on first render, only when the value changes.
import { useEffect, useRef, useState } from 'react';

/** which characters of `next` differ from `prev` at the same position (counted from the right so 9 -> 10 rolls both digits) */
export function changedFromRight(prev: string, next: string): boolean[] {
  const out: boolean[] = [];
  for (let i = 0; i < next.length; i++) {
    const j = prev.length - (next.length - i);
    out.push(j < 0 || prev[j] !== next[i]);
  }
  return out;
}

export function Roll({ value, className = '' }: { value: string | number; className?: string }) {
  const text = String(value);
  const prev = useRef(text);
  const [live, setLive] = useState(false);
  useEffect(() => {
    setLive(true);
  }, []);
  const changed = live ? changedFromRight(prev.current, text) : [];
  useEffect(() => {
    prev.current = text;
  });
  return (
    <span className={`fx-roll ${className}`.trim()}>
      {[...text].map((ch, i) => (changed[i] && /\d/.test(ch) ? <span key={`${i}:${ch}:${text}`} className="fx-d-in">{ch}</span> : ch))}
    </span>
  );
}
