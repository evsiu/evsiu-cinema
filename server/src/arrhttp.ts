// A tiny shared Radarr / Sonarr JSON client for the pipeline guards (blocklist-audit.ts, verify.ts, pipeline-stats.ts).
// X-Api-Key, a per-call timeout, errors as `METHOD /path → HTTP n`. The older modules keep their own copies (healer, research).
import type { ArrEndpoint } from './arrstatus';

export type ArrQuery = Record<string, string | number | boolean | undefined>;

export async function arrCall<T>(fetchImpl: typeof fetch, e: ArrEndpoint, method: 'GET' | 'POST' | 'DELETE', path: string, query: ArrQuery = {}, body?: unknown, timeoutMs = 15_000): Promise<T> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined) qs.set(k, String(v));
  const r = await fetchImpl(`${e.url}${path}${qs.size ? `?${qs}` : ''}`, {
    method,
    headers: { 'X-Api-Key': e.apiKey, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`${method} ${path} → HTTP ${r.status}`);
  const t = await r.text();
  return (t ? JSON.parse(t) : undefined) as T;
}

/** env helpers shared by the guards' config readers */
export const envNumber = (v: string | undefined, d: number): number => {
  const n = v === undefined || v === '' ? NaN : Number(v);
  return Number.isFinite(n) ? n : d;
};
export const envMode = (v: string | undefined, d: 'off' | 'dry' | 'on'): 'off' | 'dry' | 'on' => {
  const s = (v ?? d).toLowerCase();
  return s === 'off' || s === 'false' || s === '0' ? 'off' : s === 'dry' ? 'dry' : s === 'on' || s === 'true' || s === '1' ? 'on' : d;
};
