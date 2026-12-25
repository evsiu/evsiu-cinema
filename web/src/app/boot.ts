import { takeEarly } from './early';
// Which source the SPA runs on (MockSource or LiveSource), decided from GET /api/config. Pure and injectable so it can
// be unit-tested (tests/unit/fixes-boot.test.ts) without a browser.
//
// Rules (audit fix): a real install never falls back to the demo catalogue because the BFF was slow, restarting or
// answered 5xx. Only "there is no BFF at all" means mock:
//   - `want: 'live'` (the Docker / production build: the BFF serves this page, so it is always there): retry with
//     back-off until /api/config answers; its `mode` decides (MODE=mock answers `mock`, which is authoritative).
//   - `want: 'auto'` (dev server, static hosting): the same, except an answer that is clearly not a BFF — a 404 (or any
//     4xx) without a JSON body, or a 2xx that isn't JSON (a static host's index.html fallback) — means mock.
// Network errors, timeouts and 5xx are "unreachable" → keep retrying and show "Reconnecting to evsiu…".
import type { ConfigResponse } from '../../../shared/api';

export type BootProbe = { kind: 'bff'; mode: ConfigResponse['mode'] } | { kind: 'no-bff'; status: number } | { kind: 'unreachable'; reason: string };
export type BootWant = 'auto' | 'live';

/** back-off between /api/config attempts (the last value repeats) */
export const BOOT_BACKOFF_MS = [400, 800, 1500, 3000, 5000, 8000, 12000];
/** one attempt may take this long before it counts as unreachable */
const BOOT_TIMEOUT_MS = 4000;

let away = false;
/** the server does not count this device's network as home: its plays get the away-from-home limit (shared/quality/away.ts) */
export const countedAway = (): boolean => away;

const isJson = (ct: string | null) => !!ct && /\bjson\b/i.test(ct);

/** classify one /api/config answer (body = parsed JSON, or undefined when it wasn't JSON) */
export function classifyConfig(status: number, contentType: string | null, body: unknown): BootProbe {
  const cfg = body as Partial<ConfigResponse> | undefined;
  if (status >= 200 && status < 300) {
    if (isJson(contentType) && cfg && (cfg.mode === 'live' || cfg.mode === 'mock')) return { kind: 'bff', mode: cfg.mode };
    // a 2xx that isn't the BFF's config: a static host's SPA fallback (index.html for every path)
    return isJson(contentType) ? { kind: 'unreachable', reason: 'unexpected config answer' } : { kind: 'no-bff', status };
  }
  if (status >= 500 || status === 408 || status === 429) return { kind: 'unreachable', reason: `HTTP ${status}` };
  // a 4xx with a JSON body comes from something that speaks the API (a proxy in front of the BFF, auth): not "no BFF"
  if (isJson(contentType)) return { kind: 'unreachable', reason: `HTTP ${status}` };
  return { kind: 'no-bff', status };
}

/** what to do with a probe: run on this source, or try again */
export function bootDecision(want: BootWant, probe: BootProbe): 'mock' | 'live' | 'retry' {
  if (probe.kind === 'bff') return probe.mode;
  if (probe.kind === 'no-bff') return want === 'auto' ? 'mock' : 'retry';
  return 'retry';
}

export interface BootWaiting {
  attempt: number;
  nextInMs: number;
  reason: string;
}

export interface ResolveDeps {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  onWaiting?: (w: BootWaiting) => void;
  /** stop after this many attempts (tests); default: never give up */
  maxAttempts?: number;
}

async function probeOnce(url: string, fetchImpl: typeof fetch, early?: Promise<Response>): Promise<BootProbe> {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const t = setTimeout(() => ctl?.abort(), BOOT_TIMEOUT_MS);
  try {
    // the launch's own early request (public/boot-hints.js), still bounded by the same timeout
    const aborted = new Promise<never>((_, reject) => ctl?.signal.addEventListener('abort', () => reject(Object.assign(new Error('timed out'), { name: 'AbortError' }))));
    const res = early ? await Promise.race([early, aborted]) : await fetchImpl(url, { signal: ctl?.signal, headers: { accept: 'application/json' }, cache: 'no-store' });
    const ct = res.headers.get('content-type');
    let body: unknown;
    if (isJson(ct)) body = await res.json().catch(() => undefined);
    away = (body as Partial<ConfigResponse> | undefined)?.away === true;
    return classifyConfig(res.status, ct, body);
  } catch (e) {
    return { kind: 'unreachable', reason: (e as Error).name === 'AbortError' ? 'timed out' : 'no answer' };
  } finally {
    clearTimeout(t);
  }
}

/** ask /api/config until it decides; calls onWaiting before each retry (the "Reconnecting to evsiu…" screen) */
export async function resolveMode(url: string, want: BootWant, deps: ResolveDeps = {}): Promise<'mock' | 'live'> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    const probe = await probeOnce(url, fetchImpl, attempt === 1 && !deps.fetchImpl ? takeEarly(url, null) : undefined);
    const d = bootDecision(want, probe);
    if (d !== 'retry') return d;
    const why = probe.kind === 'unreachable' ? probe.reason : probe.kind === 'no-bff' ? `HTTP ${probe.status}` : 'unexpected answer';
    if (deps.maxAttempts && attempt >= deps.maxAttempts) throw new Error(`evsiu Media server unreachable (${why})`);
    const nextInMs = BOOT_BACKOFF_MS[Math.min(attempt - 1, BOOT_BACKOFF_MS.length - 1)];
    deps.onWaiting?.({ attempt, nextInMs, reason: why });
    await sleep(nextInMs);
  }
}
