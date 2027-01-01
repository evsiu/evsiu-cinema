import { afterEach, expect, it, vi } from 'vitest';
import { wakeDrawing } from '../../web/src/app/wake';

afterEach(() => (vi.useRealTimers(), vi.unstubAllGlobals()));

it('posts a few messages after the start, from timers, and then stops', () => {
  vi.useFakeTimers();
  let posted = 0;
  vi.stubGlobal('MessageChannel', class { port1 = { onmessage: null, close() {} }; port2 = { postMessage: () => void posted++ }; });
  wakeDrawing();
  expect(posted).toBe(0);
  vi.advanceTimersByTime(100);
  expect(posted).toBe(1);
  vi.advanceTimersByTime(60_000);
  expect(posted).toBe(4);
});

it('does nothing where there are no message channels', () => {
  vi.stubGlobal('MessageChannel', undefined);
  expect(wakeDrawing).not.toThrow();
});
