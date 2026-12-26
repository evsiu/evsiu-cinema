// Does the server answer? A server that hangs (26 Dec 2026) takes every connection and never says a word: nothing fails, so every page
// just kept loading and nobody was told. A request that waits too long asks /healthz; no answer there either means the server is silent:
// the app says so (components/OfflineLine.tsx), keeps asking, and lets a page that gave up try again once it is back.
import { useSyncExternalStore } from 'react';

const WAIT_MS = 6000;
// (a browser opens about six connections to one server: with all of them busy on a slow page the question itself waits in line)
const ASK_MS = 8000;
const AGAIN_MS = 2000;
const LATE_MS = 3000;

let silent = false;
let lastAnswer = 0;
// a packaged app (Samsung) runs from its own files: the server is the one its requests go to
let server = '';
let asking: Promise<boolean> | null = null;
const subs = new Set<() => void>();
const subscribe = (fn: () => void) => {
  subs.add(fn);
  return () => void subs.delete(fn);
};
const set = (v: boolean) => {
  if (silent === v) return;
  silent = v;
  subs.forEach((f) => f());
};
export const isSilent = (): boolean => silent;
export const useSilent = (): boolean => useSyncExternalStore(subscribe, isSilent, () => false);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** one question with a time limit; a 502 from a proxy in front of the app is not the app answering */
async function answers(): Promise<boolean> {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const t = setTimeout(() => ctl?.abort(), ASK_MS);
  try {
    return (await Promise.race([fetch(`${server}/healthz`, { cache: 'no-store', signal: ctl?.signal }), sleep(ASK_MS).then(() => null)]))?.ok === true;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

/** settles once the server answers (true: it was silent before that); everybody who waits shares one question at a time */
export function whenServerAnswers(): Promise<boolean> {
  return (asking ??= (async () => {
    let was = false;
    for (;;) {
      const asked = Date.now();
      if ((await answers()) || lastAnswer > asked) break;
      set((was = true));
      await sleep(AGAIN_MS);
    }
    set(false);
    return was;
  })().finally(() => (asking = null)));
}

/**
 * Sends a request; one that hears nothing for a while has the server asked whether it is there at all. A server that was silent and is back
 * never answers the old question when the line to it broke unnoticed: a GET fails then, and the caller's retry asks again.
 */
export async function watched(send: (signal?: AbortSignal) => Promise<Response>, base: string, again: boolean): Promise<Response> {
  server = base;
  const ctl = again && typeof AbortController !== 'undefined' ? new AbortController() : null;
  let over = false;
  let fail: (e: Error) => void;
  const stale = new Promise<never>((_, no) => (fail = no));
  const t = setTimeout(() => void whenServerAnswers().then(async (was) => {
    if (!was || !again) return;
    await sleep(LATE_MS);
    if (over) return;
    fail(new TypeError('Failed to fetch'));
    ctl?.abort();
  }), WAIT_MS);
  try {
    const res = await Promise.race([send(ctl?.signal), stale]);
    lastAnswer = Date.now();
    return res;
  } finally {
    over = true;
    clearTimeout(t);
  }
}
