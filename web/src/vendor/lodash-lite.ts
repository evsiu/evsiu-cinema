// Round 8: the twelve lodash-es functions @noriginmedia/norigin-spatial-navigation imports, as small native
// implementations. `lodash-es` is aliased to this file in web/vite.config.ts. The real ones (sortBy / filter / findKey go
// through baseIteratee, which drags in isEqual, the property-path parser, Map/Set caches …) were 112 KB of the
// 512 KB entry chunk (13.7 %, bundle audit Oct 2026); these are ~2 KB. Semantics follow lodash for the call shapes
// norigin uses (function iteratees on arrays and plain objects); tests/unit/r8-lodash-lite.test.ts checks them
// against lodash-es itself.

type Coll<T> = readonly T[] | Record<string, T> | null | undefined;

function values<T>(c: Coll<T>): T[] {
  if (c == null) return [];
  if (Array.isArray(c)) return c as T[];
  return Object.keys(c).map((k) => (c as Record<string, T>)[k]);
}

export function noop(): void {
  /* nothing */
}

let idCounter = 0;
export function uniqueId(prefix = ''): string {
  return `${prefix}${++idCounter}`;
}

export function first<T>(a: readonly T[] | null | undefined): T | undefined {
  return a && a.length ? a[0] : undefined;
}

export const assign: typeof Object.assign = Object.assign;

export function findKey<T>(obj: Record<string, T> | null | undefined, pred: (v: T, k: string, o: Record<string, T>) => unknown): string | undefined {
  if (obj == null) return undefined;
  for (const k of Object.keys(obj)) if (pred(obj[k], k, obj)) return k;
  return undefined;
}

export function forOwn<T>(obj: Record<string, T> | null | undefined, fn: (v: T, k: string, o: Record<string, T>) => unknown): Record<string, T> | null | undefined {
  if (obj == null) return obj;
  for (const k of Object.keys(obj)) if (fn(obj[k], k, obj) === false) break;
  return obj;
}

export function forEach<T>(c: Coll<T>, fn: (v: T, k: number | string, c: unknown) => unknown): Coll<T> {
  if (c == null) return c;
  if (Array.isArray(c)) {
    for (let i = 0; i < c.length; i++) if (fn(c[i], i, c) === false) break;
  } else forOwn(c as Record<string, T>, fn as (v: T, k: string, o: Record<string, T>) => unknown);
  return c;
}

export function filter<T>(c: Coll<T>, pred: (v: T, k: number | string, c: unknown) => unknown): T[] {
  const out: T[] = [];
  forEach(c, (v, k, all) => {
    if (pred(v, k, all)) out.push(v);
  });
  return out;
}

export function difference<T>(a: readonly T[] | null | undefined, ...others: (readonly T[])[]): T[] {
  if (!a) return [];
  const ex = new Set<T>();
  for (const o of others) if (Array.isArray(o)) for (const x of o) ex.add(x);
  return a.filter((x) => !ex.has(x));
}

// lodash compareAscending: values in order, then null, then undefined, then NaN; stable on ties
function rank(v: unknown): number {
  if (typeof v === 'number' && v !== v) return 3;
  if (v === undefined) return 2;
  if (v === null) return 1;
  return 0;
}
export function sortBy<T>(c: Coll<T>, iteratee: (v: T) => unknown = (v) => v): T[] {
  const list = values(c).map((v, i) => ({ v, k: iteratee(v) as number | string, i }));
  list.sort((x, y) => {
    const rx = rank(x.k);
    const ry = rank(y.k);
    if (rx !== ry) return rx - ry;
    if (rx === 0 && x.k !== y.k) return x.k > y.k ? 1 : -1;
    return x.i - y.i;
  });
  return list.map((e) => e.v);
}

interface DebounceOptions {
  leading?: boolean;
  trailing?: boolean;
  maxWait?: number;
}
export interface Debounced<A extends unknown[], R> {
  (...args: A): R | undefined;
  cancel(): void;
  flush(): R | undefined;
}

/** lodash debounce (leading / trailing / maxWait, cancel, flush) — throttle is debounce with maxWait = wait. */
export function debounce<A extends unknown[], R>(func: (...args: A) => R, wait = 0, options: DebounceOptions = {}): Debounced<A, R> {
  const leading = !!options.leading;
  const trailing = 'trailing' in options ? !!options.trailing : true;
  const maxing = 'maxWait' in options;
  const maxWait = maxing ? Math.max(Number(options.maxWait) || 0, wait) : 0;
  let lastArgs: A | undefined;
  let lastThis: unknown;
  let result: R | undefined;
  let timerId: ReturnType<typeof setTimeout> | undefined;
  let lastCallTime: number | undefined;
  let lastInvokeTime = 0;

  const invoke = (time: number) => {
    const args = lastArgs!;
    const thisArg = lastThis;
    lastArgs = lastThis = undefined;
    lastInvokeTime = time;
    result = func.apply(thisArg, args);
    return result;
  };
  const remainingWait = (time: number) => {
    const sinceCall = time - (lastCallTime ?? 0);
    const sinceInvoke = time - lastInvokeTime;
    const waiting = wait - sinceCall;
    return maxing ? Math.min(waiting, maxWait - sinceInvoke) : waiting;
  };
  const shouldInvoke = (time: number) => {
    if (lastCallTime === undefined) return true;
    const sinceCall = time - lastCallTime;
    const sinceInvoke = time - lastInvokeTime;
    return sinceCall >= wait || sinceCall < 0 || (maxing && sinceInvoke >= maxWait);
  };
  const trailingEdge = (time: number) => {
    timerId = undefined;
    if (trailing && lastArgs) return invoke(time);
    lastArgs = lastThis = undefined;
    return result;
  };
  const timerExpired = () => {
    const time = Date.now();
    if (shouldInvoke(time)) {
      trailingEdge(time);
      return;
    }
    timerId = setTimeout(timerExpired, remainingWait(time));
  };
  const leadingEdge = (time: number) => {
    lastInvokeTime = time;
    timerId = setTimeout(timerExpired, wait);
    return leading ? invoke(time) : result;
  };
  function debounced(this: unknown, ...args: A): R | undefined {
    const time = Date.now();
    const isInvoking = shouldInvoke(time);
    lastArgs = args;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    lastThis = this;
    lastCallTime = time;
    if (isInvoking) {
      if (timerId === undefined) return leadingEdge(lastCallTime);
      if (maxing) {
        clearTimeout(timerId);
        timerId = setTimeout(timerExpired, wait);
        return invoke(lastCallTime);
      }
    }
    if (timerId === undefined) timerId = setTimeout(timerExpired, wait);
    return result;
  }
  debounced.cancel = () => {
    if (timerId !== undefined) clearTimeout(timerId);
    lastInvokeTime = 0;
    lastArgs = lastCallTime = lastThis = timerId = undefined;
  };
  debounced.flush = () => (timerId === undefined ? result : trailingEdge(Date.now()));
  return debounced as Debounced<A, R>;
}

export function throttle<A extends unknown[], R>(func: (...args: A) => R, wait = 0, options: { leading?: boolean; trailing?: boolean } = {}): Debounced<A, R> {
  return debounce(func, wait, { leading: 'leading' in options ? !!options.leading : true, trailing: 'trailing' in options ? !!options.trailing : true, maxWait: wait });
}
