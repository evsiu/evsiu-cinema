// Position memory: the per-page snapshots that let Back / a tab return put the page back the way it was left (docs/position-restore-audit.md).
// Pure logic only (no DOM, no React): a bounded, expiring store of snapshots plus the rules for finding a valid focus target in content
// that may have changed since the snapshot was taken. nav/restore.ts is the DOM side.

/** what is remembered about one page */
export interface PosSnapshot {
  /** when it was taken (ms) */
  at: number;
  /** the page it belongs to (pathname) */
  path: string;
  /** window scroll */
  y: number;
  /** scrolled containers by stable id → [scrollLeft, scrollTop] (only the ones that are away from 0) */
  scrollers: Record<string, [number, number]>;
  /** the content focus key (null: none / not in the page) */
  focus: string | null;
  /** the page's own selections (season, tab, filter text…) set through usePageState, and row chunk sizes */
  ui: Record<string, string | number | boolean | null>;
  /** what the cursor was on (the control's data-testid, `card-<id>` for a title): its position in the list may have changed since */
  item?: string;
  /** how far down the screen it was: rows that came in above it since must not push it away */
  top?: number;
}

export const POS_MAX_ENTRIES = 60;
/** A snapshot older than this is not restored. It was 30 minutes, so Back after a film found nothing and opened the page behind it at its top
 *  (a friend's report, 26 Dec 2026): it has to outlast the longest thing that can be watched. Content that moved on since is handled when the
 *  place is put back (the same title wherever it is now, else its nearest neighbour). */
export const POS_TTL_MS = 12 * 60 * 60 * 1000;
export const POS_VERSION = 1;

/** insertion-ordered LRU with expiry; `now` is injectable for tests */
export class PosStore {
  private readonly m = new Map<string, PosSnapshot>();
  constructor(
    private readonly max = POS_MAX_ENTRIES,
    private readonly ttl = POS_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  get size(): number {
    return this.m.size;
  }

  keys(): string[] {
    return [...this.m.keys()];
  }

  put(key: string, snap: PosSnapshot): void {
    this.m.delete(key); // re-insert: most recently used last
    this.m.set(key, snap);
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
  }

  /** the snapshot, or undefined when there is none or it has expired (an expired one is dropped) */
  get(key: string): PosSnapshot | undefined {
    const s = this.m.get(key);
    if (!s) return undefined;
    if (this.now() - s.at > this.ttl) {
      this.m.delete(key);
      return undefined;
    }
    return s;
  }

  clear(): void {
    this.m.clear();
  }

  /** drop everything expired (called before persisting) */
  prune(): void {
    for (const [k, s] of [...this.m]) if (this.now() - s.at > this.ttl) this.m.delete(k);
  }

  toJSON(): { v: number; e: [string, PosSnapshot][] } {
    this.prune();
    return { v: POS_VERSION, e: [...this.m] };
  }

  /** load what toJSON wrote; anything malformed or from another version is ignored */
  load(raw: unknown): void {
    const o = raw as { v?: number; e?: unknown } | null;
    if (!o || o.v !== POS_VERSION || !Array.isArray(o.e)) return;
    for (const item of o.e) {
      if (!Array.isArray(item) || typeof item[0] !== 'string' || !validSnapshot(item[1])) continue;
      this.m.set(item[0], item[1] as PosSnapshot);
    }
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
    this.prune();
  }
}

export function validSnapshot(s: unknown): s is PosSnapshot {
  if (!s || typeof s !== 'object') return false;
  const o = s as Record<string, unknown>;
  return typeof o.at === 'number' && typeof o.path === 'string' && typeof o.y === 'number' && !!o.scrollers && typeof o.scrollers === 'object' && !!o.ui && typeof o.ui === 'object' && (o.focus === null || typeof o.focus === 'string');
}

/** the routes that are tabs (top bar / phone bar): coming back to one with a tab press restores it like switching apps */
export const TAB_ROOTS = ['/', '/movies', '/shows', '/sports', '/live', '/mylist', '/downloads', '/search'];

export function isTabRoot(path: string): boolean {
  return TAB_ROOTS.includes(path);
}

/** the pathname of a target such as '/live/channels' or '/search?q=x' */
const pathOf = (to: string): string => to.split(/[?#]/)[0] || '/';

/** a tab press: decides push / replace / step back (pure, unit-tested); the rule is written out in nav/tabs.ts */
export function tabMove(from: string, base: string | undefined, to: string): { kind: 'same' } | { kind: 'back' } | { kind: 'replace'; base: string } | { kind: 'push'; base: string | undefined } {
  const toPath = pathOf(to);
  if (toPath === from) return { kind: 'same' };
  if (isTabRoot(from) && base !== undefined) {
    // already tab hopping: back to where it started is one step back, anywhere else replaces this entry
    if (toPath === base) return { kind: 'back' };
    return { kind: 'replace', base };
  }
  // the first hop: from a tab it remembers where it started; from any other page (a title, Settings) it is a normal forward step
  return { kind: 'push', base: isTabRoot(from) ? from : undefined };
}

/**
 * Which stored snapshot a navigation restores (null: none, the page starts fresh).
 *  - history Back / Forward (POP) → the entry's own snapshot
 *  - a forward navigation (PUSH / REPLACE) to a tab root from another page → that tab's last snapshot (Search always opens empty)
 *  - any other forward navigation → fresh (a new page)
 */
export function restoreKeyFor(navType: 'POP' | 'PUSH' | 'REPLACE', historyKey: string, path: string, fromPath: string | null): string | null {
  if (navType === 'POP') return histKey(historyKey);
  if (isTabRoot(path) && path !== '/search' && fromPath !== null && fromPath !== path) return tabKey(path);
  return null;
}

export const histKey = (locationKey: string): string => `h:${locationKey}`;
export const tabKey = (path: string): string => `t:${path}`;

/**
 * Candidates for a focus key whose element is gone, nearest first: the same list with a smaller index (`EP-2-7` → `EP-2-6` … `EP-2-0`),
 * then the same list's first item. The caller takes the first one that exists. (A deleted card lands on its left neighbour, a list that
 * shrank lands on its last item.) Bounded so a huge index doesn't produce thousands of probes.
 */
export function fallbackKeys(key: string, limit = 60): string[] {
  const m = /^(.*-)(\d+)$/.exec(key);
  if (!m) return [];
  const prefix = m[1];
  const n = Number(m[2]);
  const out: string[] = [];
  for (let i = n - 1; i >= 0 && out.length < limit; i--) out.push(`${prefix}${i}`);
  return out;
}

/** the list a focus key belongs to (`EP-2-7` -> `EP-2-`), or null for a key that is not an indexed list item */
export function listPrefix(key: string): string | null {
  const m = /^(.*-)\d+$/.exec(key);
  return m ? m[1] : null;
}

/**
 * Of the keys that exist in the same list, the one nearest to `key`: the highest index below it (a deleted card lands on its left
 * neighbour, a list that shrank on its last item), else the lowest above it.
 */
export function nearestSibling(key: string, siblings: readonly string[]): string | null {
  const prefix = listPrefix(key);
  if (prefix === null) return null;
  const n = Number(key.slice(prefix.length));
  let below = -1;
  let above = Infinity;
  for (const k of siblings) {
    if (!k.startsWith(prefix)) continue;
    const rest = k.slice(prefix.length);
    if (!/^\d+$/.test(rest)) continue;
    const i = Number(rest);
    if (i < n && i > below) below = i;
    else if (i > n && i < above) above = i;
  }
  if (below >= 0) return `${prefix}${below}`;
  return above !== Infinity ? `${prefix}${above}` : null;
}

/** where the remembered item is now: its own key when it still sits there (or nothing is known about it), the key it moved to, or, when it is
 *  not in the list any more, the remembered position. `list` = the keys of the same list with what each shows. */
export function followItem(key: string, item: string | undefined, list: readonly { key: string; item: string | null }[]): string {
  if (!item) return key;
  if (list.some((x) => x.key === key && x.item === item)) return key;
  return list.find((x) => x.item === item)?.key ?? key;
}

/** the first of `key` and its fallbacks that `exists` accepts */
export function resolveFocus(key: string, exists: (k: string) => boolean): string | null {
  if (exists(key)) return key;
  for (const k of fallbackKeys(key)) if (exists(k)) return k;
  return null;
}

/** a saved scroll offset clamped to what the content allows now (content that shrank never leaves the page scrolled into blank space) */
export function clampOffset(want: number, max: number): number {
  if (!(want > 0) || !(max > 0)) return 0;
  return Math.min(Math.round(want), Math.floor(max));
}

/** a stored offset is applied only once the content is long enough to hold it (within a pixel), so a half-loaded page doesn't take a clamped value */
export function canApply(want: number, max: number): boolean {
  return want <= 0 || max + 1 >= want;
}

/** which focus keys belong in a snapshot: page content only (the top bar, the Back chip, the sidebar and sheets are chrome around it) */
export function isContentKey(key: string | null | undefined): key is string {
  if (!key) return false;
  return !/^(TAB-|TABS|TOP-|TOPRIGHT|ROUTE-|SB-|SIDEBAR|SHEET|REAUTH|TRAILER|MODAL)/.test(key);
}

/** compare two snapshots' substance (for skipping a write that changes nothing) */
export function sameSnapshot(a: PosSnapshot, b: PosSnapshot): boolean {
  if (a.y !== b.y || a.focus !== b.focus || a.path !== b.path || a.item !== b.item) return false;
  const ka = Object.keys(a.scrollers);
  if (ka.length !== Object.keys(b.scrollers).length) return false;
  for (const k of ka) {
    const x = a.scrollers[k];
    const y = b.scrollers[k];
    if (!y || x[0] !== y[0] || x[1] !== y[1]) return false;
  }
  const ua = Object.keys(a.ui);
  if (ua.length !== Object.keys(b.ui).length) return false;
  for (const k of ua) if (a.ui[k] !== b.ui[k]) return false;
  return true;
}

// ---- the restore plan (pure: given what the page offers right now, what to apply this tick) ----

/** the restore keeps trying for this long, then applies what it can (clamped) and stops */
export const RESTORE_FINAL_MS = 2000;
/** while the page is still growing / mounting lanes (probe.busy) the restore keeps trying, but never longer than this */
export const RESTORE_HARD_MS = 6000;
/** a page that has nothing to show yet (its server is slow) is waited for this long, on top of the times above */
export const RESTORE_LOADING_MS = 30_000;
/** arrow presses made before the place is back wait for it, but not longer than this once the page has content */
export const RESTORE_HOLD_MS = 2500;
/** a page that is still too short for the remembered scroll after this long is scrolled to its end (lazy lanes mount near the viewport, and grow the page) */
export const RESTORE_NUDGE_MS = 500;
/** a focus target that still does not exist after this long is replaced by its nearest existing neighbour */
export const RESTORE_FALLBACK_MS = 1500;
/** focus waits for the scroll offsets to be in place, but not longer than this */
export const RESTORE_FOCUS_AFTER_MS = 700;

export interface RestoreProgress {
  y: boolean;
  scrollers: ReadonlySet<string>;
  focus: boolean;
}

export interface RestoreProbe {
  /** document height - viewport height */
  maxY: number;
  /** the scrollers that exist in the page right now, with how far each can scroll */
  scrollers: Record<string, { maxL: number; maxT: number }>;
  exists(focusKey: string): boolean;
  /** the existing focus keys that start with `prefix` (a list's items), for the nearest-neighbour fallback */
  keysWithPrefix?(prefix: string): string[];
  /** the page is still changing (its height grew a moment ago, or a lane is still loading): lazy lanes that mount after the scroll may yet appear */
  busy?: boolean;
}

export interface RestoreStep {
  y?: number;
  /** the page is too short for the remembered scroll yet: scroll this far (its end) to make the lazy lanes below mount; y is not done */
  nudgeY?: number;
  scrollers: [string, number, number][];
  focus?: string;
  /** nothing more to do (everything applied, or the time is up) */
  done: boolean;
  /** time is up and the focus target (and every fallback) is missing: the page's own initial focus applies */
  focusMissed: boolean;
}

export function planRestore(snap: PosSnapshot, done: RestoreProgress, probe: RestoreProbe, elapsedMs: number): RestoreStep {
  const busy = !!probe.busy && elapsedMs < RESTORE_HARD_MS;
  const final = elapsedMs >= RESTORE_FINAL_MS && !busy;
  const out: RestoreStep = { scrollers: [], done: false, focusMissed: false };
  let yDone = done.y;
  if (!yDone) {
    if (snap.y <= 0) yDone = true;
    else if (canApply(snap.y, probe.maxY) || final) {
      out.y = clampOffset(snap.y, probe.maxY);
      yDone = true;
    } else if (elapsedMs >= RESTORE_NUDGE_MS && probe.maxY > 0) out.nudgeY = clampOffset(snap.y, probe.maxY);
  }
  let scDone = true;
  for (const id of Object.keys(snap.scrollers)) {
    if (done.scrollers.has(id)) continue;
    const p = probe.scrollers[id];
    if (!p) continue; // not mounted (a row far from the viewport): applied when it mounts
    const [l, t] = snap.scrollers[id];
    if ((canApply(l, p.maxL) && canApply(t, p.maxT)) || final) out.scrollers.push([id, clampOffset(l, p.maxL), clampOffset(t, p.maxT)]);
    else scDone = false;
  }
  let focusDone = done.focus || !snap.focus;
  if (!focusDone && snap.focus && ((yDone && scDone) || elapsedMs >= RESTORE_FOCUS_AFTER_MS)) {
    if (probe.exists(snap.focus)) {
      out.focus = snap.focus;
      focusDone = true;
    } else if (elapsedMs >= RESTORE_FALLBACK_MS && !busy) {
      const prefix = listPrefix(snap.focus);
      const f = resolveFocus(snap.focus, probe.exists) ?? (prefix !== null && probe.keysWithPrefix ? nearestSibling(snap.focus, probe.keysWithPrefix(prefix)) : null);
      if (f) {
        out.focus = f;
        focusDone = true;
      }
    }
  }
  out.done = (yDone && scDone && focusDone) || final;
  out.focusMissed = final && !focusDone;
  return out;
}
