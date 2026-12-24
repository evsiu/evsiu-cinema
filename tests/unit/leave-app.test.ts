// web/src/native/leave.ts: Back on Home says how to leave, the second Back leaves; the same rule on every TV app, inert in a browser.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const g = globalThis as unknown as Record<string, unknown>;
g.window = globalThis;
const { AGAIN_MS, backOnHome, canLeaveApp, forgetLeave } = await import('../../web/src/native/leave');

describe('leaving the TV app from Home', () => {
  const exitApp = vi.fn();
  const say = vi.fn();
  beforeEach(() => {
    exitApp.mockClear();
    say.mockClear();
    forgetLeave();
    g.evsiuNative = { exitApp, play: () => true, capabilities: () => '{}' };
  });

  it('asks first, then leaves', () => {
    backOnHome(say, 1000);
    expect(say).toHaveBeenCalledTimes(1);
    expect(exitApp).not.toHaveBeenCalled();
    backOnHome(say, 1000 + AGAIN_MS - 1);
    expect(exitApp).toHaveBeenCalledTimes(1);
    expect(say).toHaveBeenCalledTimes(1);
  });

  it('asks again when the message is gone, or when another Back came between', () => {
    backOnHome(say, 1000);
    backOnHome(say, 1000 + AGAIN_MS);
    expect(say).toHaveBeenCalledTimes(2);
    forgetLeave();
    backOnHome(say, 1100 + AGAIN_MS);
    expect(say).toHaveBeenCalledTimes(3);
    expect(exitApp).not.toHaveBeenCalled();
  });

  it('Samsung: the TV closes the app the same way', () => {
    delete g.evsiuNative;
    g.tizen = { application: { getCurrentApplication: () => ({ exit: exitApp }) } };
    backOnHome(say, 1000);
    expect(exitApp).not.toHaveBeenCalled();
    backOnHome(say, 1500);
    expect(exitApp).toHaveBeenCalledTimes(1);
    delete g.tizen;
  });

  it('a browser has nothing to leave: no message', () => {
    delete g.evsiuNative;
    expect(canLeaveApp()).toBe(false);
    backOnHome(say, 1000);
    expect(say).not.toHaveBeenCalled();
  });
});
