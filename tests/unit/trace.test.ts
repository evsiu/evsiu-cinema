import { describe, expect, it } from 'vitest';
import { span, traced } from '../../server/src/trace';

describe('search step timings (Server-Timing)', () => {
  it('collects spans by name inside a traced request, parallel ones too', async () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const { value, timing } = await traced(async () => {
      await Promise.all([span('up.search', () => wait(20)), span('up.search', () => wait(40)), span('library', () => wait(5))]);
      return 7;
    });
    expect(value).toBe(7);
    expect(timing).toMatch(/^up\.search;dur=\d+\.\d;desc="n=2 sum=\d+", library;dur=/);
  });
  it('outside a traced request a span only runs the work', async () => {
    expect(await span('x', async () => 3)).toBe(3);
  });
  it('a failing step still counts and the error goes on', async () => {
    const r = traced(async () => span('bad', async () => { throw new Error('no'); }));
    await expect(r).rejects.toThrow('no');
  });
});
