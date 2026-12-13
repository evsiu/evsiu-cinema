// Requests public/boot-hints.js started before the bundle parsed (speed pass, 13 Dec 2026). The app takes each one once, only when it
// would have sent exactly that request (same path, same session) within a few seconds of the launch; anything else asks the server itself.

interface Early {
  at: number;
  /** the session header it was sent with ('' = none) */
  s: string;
  p: Promise<Response>;
}

/** older than this, an answer is no longer "this launch's" (the app was slow to ask: something else happened first) */
const MAX_AGE_MS = 15_000;

export function takeEarly(path: string, session: string | null | undefined): Promise<Response> | undefined {
  // the app is asking for itself now: a hints script that runs later (async scripts have no order) must not send the same request again
  (globalThis as unknown as { __evsiuBooted?: boolean }).__evsiuBooted = true;
  const all = (globalThis as unknown as { __evsiuEarly?: Record<string, Early | undefined> }).__evsiuEarly;
  const e = all?.[path];
  if (!all || !e) return undefined;
  delete all[path];
  if (Date.now() - e.at > MAX_AGE_MS || e.s !== (session ?? '')) {
    e.p.then((r) => r.body?.cancel()).catch(() => undefined);
    return undefined;
  }
  return e.p;
}
