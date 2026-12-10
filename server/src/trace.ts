// Per-request step timings for the Server-Timing header (DevTools and the PC probes read them): a request run inside traced() collects
// span() times by name (count, total, longest); outside one, span() just runs the work. No logging, nothing kept after the answer.
import { AsyncLocalStorage } from 'node:async_hooks';

type Spans = Map<string, { n: number; ms: number; max: number }>;
const als = new AsyncLocalStorage<Spans>();

export async function traced<T>(work: () => Promise<T>): Promise<{ value: T; timing: string }> {
  const spans: Spans = new Map();
  const value = await als.run(spans, work);
  return { value, timing: timingHeader(spans) };
}

/** times `work` under `name` when a traced request is running */
export async function span<T>(name: string, work: () => Promise<T>): Promise<T> {
  const spans = als.getStore();
  if (!spans) return work();
  const t = performance.now();
  try {
    return await work();
  } finally {
    const ms = performance.now() - t;
    const e = spans.get(name) ?? { n: 0, ms: 0, max: 0 };
    e.n++;
    e.ms += ms;
    e.max = Math.max(e.max, ms);
    spans.set(name, e);
  }
}

/** `name;dur=<longest>;desc="n=<count> sum=<total>"`, longest first, at most 24 entries */
export function timingHeader(spans: Spans): string {
  return [...spans.entries()]
    .sort((a, b) => b[1].max - a[1].max)
    .slice(0, 24)
    .map(([k, e]) => `${k.replace(/[^\w.-]/g, '_')};dur=${e.max.toFixed(1)};desc="n=${e.n} sum=${e.ms.toFixed(0)}"`)
    .join(', ');
}
