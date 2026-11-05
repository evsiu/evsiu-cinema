// Visual-quality proof for the image proxy's encode settings (batch 9). For every picture in a folder and each target width:
// reference = Lanczos downscale of the original; candidate = what the proxy serves (AVIF / WebP) decoded back; reports bytes, PSNR (dB)
// and mean SSIM (8x8 windows, stride 4, on luma) against the reference, next to the JPEG the upstream would have sent.
//   node scripts/imgquality.mjs <dir> [--widths 342,480,1280,1920] [--avif 62] [--webp 85]
import sharp from 'sharp';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
const arg = (n, d) => (process.argv.includes('--' + n) ? process.argv[process.argv.indexOf('--' + n) + 1] : d);
const widths = String(arg('widths', '342,480,1280,1920')).split(',').map(Number);
const qa = Number(arg('avif', 62)), qw = Number(arg('webp', 85)), qj = Number(arg('jpeg', 86));
const luma = async (buf) => {
  const { data, info } = await sharp(buf).removeAlpha().toColourspace('b-w').raw().toBuffer({ resolveWithObject: true });
  return { d: data, w: info.width, h: info.height };
};
function ssim(a, b) {
  const C1 = 6.5025, C2 = 58.5225, W = 8, S = 4;
  let sum = 0, n = 0;
  for (let y = 0; y + W <= a.h; y += S) for (let x = 0; x + W <= a.w; x += S) {
    let ma = 0, mb = 0;
    for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) { const k = (y + j) * a.w + x + i; ma += a.d[k]; mb += b.d[k]; }
    ma /= 64; mb /= 64;
    let va = 0, vb = 0, cv = 0;
    for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) { const k = (y + j) * a.w + x + i; const da = a.d[k] - ma, db = b.d[k] - mb; va += da * da; vb += db * db; cv += da * db; }
    va /= 63; vb /= 63; cv /= 63;
    sum += ((2 * ma * mb + C1) * (2 * cv + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2)); n++;
  }
  return sum / n;
}
function psnr(a, b) { let e = 0; for (let k = 0; k < a.d.length; k++) { const d = a.d[k] - b.d[k]; e += d * d; } e /= a.d.length; return e === 0 ? 99 : 10 * Math.log10(65025 / e); }
const rows = [];
for (const f of readdirSync(dir).filter((f) => /\.(jpe?g|png)$/i.test(f))) {
  const src = join(dir, f);
  const meta = await sharp(src).metadata();
  for (const w of widths) {
    if (w > meta.width) continue;
    const ref = await sharp(src).resize({ width: w, kernel: 'lanczos3' }).png().toBuffer();
    const R = await luma(ref);
    const cands = {
      avif: await sharp(src).resize({ width: w }).avif({ quality: qa, effort: 2 }).toBuffer(),
      webp: await sharp(src).resize({ width: w }).webp({ quality: qw, effort: 2 }).toBuffer(),
      jpeg: await sharp(src).resize({ width: w }).jpeg({ quality: qj, mozjpeg: true }).toBuffer(),
      jpeg96: await sharp(src).resize({ width: w }).jpeg({ quality: 96 }).toBuffer(), // what Jellyfin's maxWidth&quality=96 sends on a cold miss
    };
    for (const [fmt, buf] of Object.entries(cands)) {
      const C = await luma(buf);
      rows.push({ file: f.slice(0, 10), w, fmt, kb: +(buf.length / 1024).toFixed(1), ssim: +ssim(R, C).toFixed(4), psnr: +psnr(R, C).toFixed(1) });
    }
  }
}
console.table(rows);
const agg = {};
for (const r of rows) { const a = (agg[r.fmt] ??= { n: 0, kb: 0, ssim: 0, psnr: 0, minSsim: 1 }); a.n++; a.kb += r.kb; a.ssim += r.ssim; a.psnr += r.psnr; a.minSsim = Math.min(a.minSsim, r.ssim); }
for (const [k, a] of Object.entries(agg)) console.log(k.padEnd(7), 'avg KB', (a.kb / a.n).toFixed(1), 'avg SSIM', (a.ssim / a.n).toFixed(4), 'min SSIM', a.minSsim, 'avg PSNR', (a.psnr / a.n).toFixed(1));
