// A tiny shared Radarr / Sonarr JSON client for the pipeline guards (blocklist-audit.ts, verify.ts, pipeline-stats.ts).
// X-Api-Key, a per-call timeout, errors as `METHOD /path → HTTP n` (with `.status`). Also behind healer, janitor, research and episodeget.
import type { ArrEndpoint } from './arrstatus';

export type ArrQuery = Record<string, string | number | boolean | undefined>;

export async function arrCall<T>(fetchImpl: typeof fetch, e: ArrEndpoint, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, query: ArrQuery = {}, body?: unknown, timeoutMs = 15_000, label?: string): Promise<T> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined) qs.set(k, String(v));
  const r = await fetchImpl(`${e.url}${path}${qs.size ? `?${qs}` : ''}`, {
    method,
    headers: { 'X-Api-Key': e.apiKey, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) {
    // with a label (episodeget: 'Sonarr') the message also carries the first 200 characters of the arr's reply
    const msg = label ? `${label} ${method} ${path} → ${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}` : `${method} ${path} → HTTP ${r.status}`;
    throw Object.assign(new Error(msg), { status: r.status });
  }
  const t = await r.text();
  return (t ? JSON.parse(t) : undefined) as T;
}

