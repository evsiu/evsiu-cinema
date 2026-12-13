// Speed pass (13 Dec 2026): requests public/boot-hints.js starts before the bundle parses are taken once, only for exactly that request.
import { afterEach, describe, expect, it } from 'vitest';
import { takeEarly } from '../../web/src/app/early';

type G = { __evsiuEarly?: Record<string, unknown> };
const put = (path: string, s: string, at = Date.now()) => {
  const p = Promise.resolve(new Response('{"ok":1}'));
  ((globalThis as G).__evsiuEarly ??= {})[path] = { at, s, p };
  return p;
};

describe('early launch requests', () => {
  afterEach(() => delete (globalThis as G).__evsiuEarly);
  it('is taken once, for the same path and session', () => {
    const p = put('/api/home', 'sess-1');
    expect(takeEarly('/api/home', 'sess-1')).toBe(p);
    expect(takeEarly('/api/home', 'sess-1')).toBeUndefined();
  });
  it('another session (a profile switch since) asks the server itself', () => {
    put('/api/home', 'sess-1');
    expect(takeEarly('/api/home', 'sess-2')).toBeUndefined();
    expect(takeEarly('/api/home', 'sess-1')).toBeUndefined(); // dropped, not kept for later
  });
  it('a request sent without a session matches only a caller without one', () => {
    put('/api/config', '');
    expect(takeEarly('/api/config', 'sess-1')).toBeUndefined();
    put('/api/config', '');
    expect(takeEarly('/api/config', null)).toBeDefined();
  });
  it('an answer from long before is not this launch any more', () => {
    put('/api/home', 's', Date.now() - 60_000);
    expect(takeEarly('/api/home', 's')).toBeUndefined();
  });
  it('nothing started: undefined', () => {
    expect(takeEarly('/api/home', 's')).toBeUndefined();
  });
});

describe('order of the launch scripts', () => {
  it('once the app has asked, a hints script that runs late sees it and sends nothing', () => {
    delete (globalThis as { __evsiuBooted?: boolean }).__evsiuBooted;
    takeEarly('/api/config', null);
    expect((globalThis as { __evsiuBooted?: boolean }).__evsiuBooted).toBe(true);
  });
});
