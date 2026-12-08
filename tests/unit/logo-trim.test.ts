import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { LOGO_MIN_LONG, logoUpscale, trimMargin } from '../../server/src/images/logopick';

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
  it('a faint glow / drop shadow around the mark does not widen the box', async () => {
    // 300x300 transparent canvas, a 60x40 mark at (120,130), and a wide alpha-20 halo (x 40..260, y 60..240)
    const halo = await sharp({ create: { width: 220, height: 180, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 20 / 255 } } }).png().toBuffer();
    const mk = await sharp({ create: { width: 60, height: 40, channels: 4, background: { r: 200, g: 30, b: 30, alpha: 1 } } }).png().toBuffer();
    const img = await sharp({ create: { width: 300, height: 300, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: halo, left: 40, top: 60 }, { input: mk, left: 120, top: 130 }]).png().toBuffer();
    const t = await trimMargin(img, S);
    const m = await sharp(t!).metadata();
    // the mark itself, not the 220x180 halo
    expect([m.width, m.height]).toEqual([60, 40]);
  });
  it('a logo on a flat opaque plate is still trimmed by colour', async () => {
    const mk = await sharp({ create: { width: 50, height: 30, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();
    const img = await sharp({ create: { width: 200, height: 120, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } }).composite([{ input: mk, left: 70, top: 40 }]).png().toBuffer();
    const m = await sharp((await trimMargin(img, S))!).metadata();
    expect([m.width, m.height]).toEqual([50, 30]);
  });
});

describe('logo upscale target', () => {
  it('brings the long side to 256 (aspect kept) and leaves big logos and unknown sizes alone', () => {
    expect(logoUpscale(64, 96)).toEqual({ width: 171, height: 256 });
    expect(logoUpscale(100, 50)).toEqual({ width: 256, height: 128 });
    expect(logoUpscale(LOGO_MIN_LONG, 40)).toBeNull();
    expect(logoUpscale(960, 458)).toBeNull();
    expect(logoUpscale(undefined, 50)).toBeNull();
    expect(logoUpscale(0, 0)).toBeNull();
  });
  it('never enlarges more than 6x', () => {
    expect(logoUpscale(20, 10)).toEqual({ width: 120, height: 60 });
  });
});
