import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** "Notify me" while the browser's own question is still open (Firefox leaves it open until it is answered) */
type Inside = { subscribePush(): Promise<boolean>; registerPush(): Promise<boolean> };

describe('Notify me: the browser asks for permission', () => {
  let answer: (p: NotificationPermission) => void;
  const N = { permission: 'default' as NotificationPermission, requestPermission: () => new Promise<NotificationPermission>((r) => (answer = (p) => ((N.permission = p), r(p)))) };
  const source = async () => {
    const { LiveSource } = await import('../../web/src/data/live/LiveSource');
    const s = Object.create(LiveSource.prototype) as Inside;
    s.registerPush = vi.fn(async () => true);
    return s;
  };
  beforeEach(() => {
    vi.useFakeTimers();
    N.permission = 'default';
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('PushManager', class {});
    vi.stubGlobal('navigator', { serviceWorker: {}, userAgent: '' });
    vi.stubGlobal('location', { href: 'https://tv.local/', origin: 'https://tv.local', search: '' });
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined });
    vi.stubGlobal('Notification', N);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('answers after 3 s when nobody replied, and a later "Allow" still signs the device up', async () => {
    const s = await source();
    const done = s.subscribePush();
    await vi.advanceTimersByTimeAsync(3000);
    expect(await done).toBe(false);
    expect(s.registerPush).not.toHaveBeenCalled();
    answer('granted');
    await vi.advanceTimersByTimeAsync(0);
    expect(s.registerPush).toHaveBeenCalledTimes(1);
  });
  it('signs up once on a quick "Allow"', async () => {
    const s = await source();
    const done = s.subscribePush();
    answer('granted');
    expect(await done).toBe(true);
    expect(s.registerPush).toHaveBeenCalledTimes(1);
  });
  it('never signs up after "Block", early or late', async () => {
    const s = await source();
    const early = s.subscribePush();
    answer('denied');
    expect(await early).toBe(false);
    N.permission = 'default';
    const late = s.subscribePush();
    await vi.advanceTimersByTimeAsync(3000);
    expect(await late).toBe(false);
    answer('denied');
    await vi.advanceTimersByTimeAsync(0);
    expect(s.registerPush).not.toHaveBeenCalled();
  });
});
