import { describe, expect, it } from 'vitest';
import { liveInfoSoon } from '../../server/src/catalog/catalog';

const base = { channelId: 'jf-1', number: '5', name: 'Five' };
describe('liveInfoSoon: a live play never waits for the whole guide', () => {
  it('uses the guide answer when it is quick', async () => {
    expect(await liveInfoSoon(Promise.resolve({ ...base, now: { id: 'p', title: 'News' } as never }), base, 200)).toMatchObject({ now: { title: 'News' } });
  });
  it('answers with the channel alone when the guide is slow, failed or missing', async () => {
    const t = Date.now();
    expect(await liveInfoSoon(new Promise(() => undefined), base, 50)).toEqual(base);
    expect(Date.now() - t).toBeLessThan(500);
    expect(await liveInfoSoon(Promise.reject(new Error('x')), base, 50)).toEqual(base);
    expect(await liveInfoSoon(Promise.resolve(undefined), base, 50)).toEqual(base);
    expect(await liveInfoSoon(undefined, base, 50)).toEqual(base);
  });
});
