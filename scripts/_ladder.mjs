import sharp from 'sharp';
const files = ['9cqNxx0GxF0bflZmeSMuL5tnGzr.jpg', 'rktDFPbfHfUbArZ6OOOKsXcv0Bm.jpg', '3bhkrj58Vtu7enYsRolD1fZdja1.jpg'].map((f) => '/tmp/claude-0/scratch/tmdb/' + f);
const luma = async (b) => { const { data, info } = await sharp(b).removeAlpha().toColourspace('b-w').raw().toBuffer({ resolveWithObject: true }); return { d: data, w: info.width, h: info.height }; };
function ssim(a, b) { const C1 = 6.5025, C2 = 58.5225, W = 8, S = 8; let sum = 0, n = 0; for (let y = 0; y + W <= a.h; y += S) for (let x = 0; x + W <= a.w; x += S) { let ma = 0, mb = 0; for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) { const k = (y + j) * a.w + x + i; ma += a.d[k]; mb += b.d[k]; } ma /= 64; mb /= 64; let va = 0, vb = 0, cv = 0; for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) { const k = (y + j) * a.w + x + i; const da = a.d[k] - ma, db = b.d[k] - mb; va += da * da; vb += db * db; cv += da * db; } va /= 63; vb /= 63; cv /= 63; sum += ((2 * ma * mb + C1) * (2 * cv + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2)); n++; } return sum / n; }
for (const w of [480, 1920]) {
  const acc = {};
  for (const f of files) {
    const R = await luma(await sharp(f).resize({ width: w, kernel: 'lanczos3' }).png().toBuffer());
    for (const [name, mk] of [['avif62', (i) => i.avif({ quality: 62, effort: 2 })], ['avif68', (i) => i.avif({ quality: 68, effort: 2 })], ['avif74', (i) => i.avif({ quality: 74, effort: 2 })], ['avif80', (i) => i.avif({ quality: 80, effort: 2 })], ['webp85', (i) => i.webp({ quality: 85, effort: 2 })], ['webp90', (i) => i.webp({ quality: 90, effort: 2 })], ['jpeg86', (i) => i.jpeg({ quality: 86, mozjpeg: true })]]) {
      const t0 = Date.now();
      const buf = await mk(sharp(f).resize({ width: w })).toBuffer();
      const ms = Date.now() - t0;
      const C = await luma(buf);
      const a = (acc[name] ??= { kb: 0, s: 0, ms: 0, n: 0 });
      a.kb += buf.length / 1024; a.s += ssim(R, C); a.ms += ms; a.n++;
    }
  }
  console.log('width', w);
  for (const [k, a] of Object.entries(acc)) console.log(' ', k.padEnd(8), 'KB', (a.kb / a.n).toFixed(1).padStart(7), 'SSIM', (a.s / a.n).toFixed(4), 'encode ms', Math.round(a.ms / a.n));
}
