import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { trimMargin } from '../../server/src/logopick';

const S = sharp as unknown as Parameters<typeof trimMargin>[1];

// a 200x100 transparent canvas with a 40x40 mark drawn well off-centre (x 10..50, y 5..45)
async function offCentre(): Promise<Buffer> {
  const mark = await sharp({ create: { width: 40, height: 40, channels: 4, background: { r: 200, g: 30, b: 30, alpha: 1 } } }).png().toBuffer();
  return sharp({ create: { width: 200, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: mark, left: 10, top: 5 }]).png().toBuffer();
}

describe('logo margin trim', () => {
  it('cuts an off-centre mark down to its own box (so it sits in the middle of its tile)', async () => {
    const t = await trimMargin(await offCentre(), S);
    expect(t).not.toBeNull();
    const m = await sharp(t!).metadata();
    expect([m.width, m.height]).toEqual([40, 40]);
  });
  it('leaves an already tight logo alone', async () => {
    const tight = await sharp({ create: { width: 60, height: 30, channels: 4, background: { r: 10, g: 200, b: 10, alpha: 1 } } }).png().toBuffer();
    expect(await trimMargin(tight, S)).toBeNull();
  });
  it('garbage bytes do not throw', async () => {
    expect(await trimMargin(Buffer.from('nope'), S)).toBeNull();
  });
});
