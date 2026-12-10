// Find how a second copy's audio (another release, another language) lines up with the playing copy: a constant offset plus a
// speed ratio (PAL 25 fps copies run 4.27 % fast; some 24.000 vs 23.976). The music and effects are the same in every dub, the
// dialogue is not; waveform cross-correlation still peaks where the shared sound lines up.
// usage: node sync.mjs <fileA> <audioIdxA> <fileB> <audioIdxB> [durationSec]
// prints JSON: { ratio, offsetSec (tB = tA * ratio + offset), probes: [...], confidence, ms }
import { spawn } from 'node:child_process';

const [fileA, idxA, fileB, idxB, durArg] = process.argv.slice(2);
const FS = 4000;
const WIN = 20; // seconds of A per probe
const SEARCH = 60; // +- seconds searched in B
const RATIOS = [1, 25 / 23.976, 23.976 / 25, 24 / 23.976, 23.976 / 24, 25 / 24, 24 / 25];

function decode(file, idx, start, len, ratio = 1) {
  return new Promise((res, rej) => {
    const ss = Math.max(0, start);
    // asetrate*ratio then resample: plays the copy 'ratio' times faster, like a PAL speed-up undone
    const af = ratio === 1 ? `aresample=${FS}` : `aresample=48000,asetrate=${Math.round(48000 * ratio)},aresample=${FS}`;
    const args = ['-v', 'error', '-ss', String(ss), '-t', String(len), '-i', file, '-map', `0:a:${idx}`, '-ac', '1', '-af', af, '-f', 'f32le', '-'];
    const p = spawn('ffmpeg', args);
    const chunks = [];
    p.stdout.on('data', (c) => chunks.push(c));
    p.stderr.on('data', () => {});
    p.on('close', (code) => {
      if (code !== 0 && !chunks.length) return rej(new Error(`ffmpeg ${code}`));
      const b = Buffer.concat(chunks);
      res({ x: new Float32Array(b.buffer, b.byteOffset, Math.floor(b.length / 4)), lead: start < 0 ? -start : 0 });
    });
  });
}
function probeDur(file) {
  return new Promise((res) => {
    const p = spawn('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
    let o = '';
    p.stdout.on('data', (c) => (o += c));
    p.on('close', () => res(Number(o) || 0));
  });
}

// in-place iterative radix-2 FFT on separate re/im arrays
function fft(re, im, inv) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inv ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}
const prewhiten = (x) => {
  // first difference: flattens the spectrum so the shared transients (hits, music attacks) dominate, not the low hum
  const y = new Float64Array(x.length);
  for (let i = 1; i < x.length; i++) y[i] = x[i] - x[i - 1];
  return y;
};
/** best lag of a inside b (samples), with a peak-to-noise score */
function xcorr(a, b) {
  let n = 1;
  while (n < a.length + b.length) n <<= 1;
  const ar = new Float64Array(n), ai = new Float64Array(n), br = new Float64Array(n), bi = new Float64Array(n);
  ar.set(a); br.set(b);
  fft(ar, ai, false); fft(br, bi, false);
  // B * conj(A)
  for (let i = 0; i < n; i++) {
    const r = br[i] * ar[i] + bi[i] * ai[i], im = bi[i] * ar[i] - br[i] * ai[i];
    // phase transform (GCC-PHAT): keeps only the timing, so loud dialogue in one language can't swamp the shared effects
    const m = Math.hypot(r, im) || 1;
    br[i] = r / m; bi[i] = im / m;
  }
  fft(br, bi, true);
  const valid = b.length - a.length;
  let best = 0, bi0 = 0, sum = 0;
  for (let i = 0; i <= valid; i++) {
    const v = br[i];
    sum += Math.abs(v);
    if (v > best) { best = v; bi0 = i; }
  }
  const mean = sum / (valid + 1);
  return { lag: bi0, score: best / (mean || 1) };
}

const t0 = Date.now();
const durA = Number(durArg) || (await probeDur(fileA));
const points = [0.12, 0.3, 0.5, 0.7, 0.88].map((f) => Math.round(durA * f));
let bestR = null;
for (const r of RATIOS) {
  // one probe decides the ratio; the rest confirm it
  const tA = points[2];
  const A = await decode(fileA, idxA, tA, WIN);
  const centre = tA / r;
  const B = await decode(fileB, idxB, centre - SEARCH, 2 * SEARCH + WIN, r);
  const { lag, score } = xcorr(prewhiten(A.x), prewhiten(B.x));
  if (!bestR || score > bestR.score) bestR = { r, score, lag };
}
const r = bestR.r;
const probes = [];
for (const tA of points) {
  const A = await decode(fileA, idxA, tA, WIN);
  const startB = tA / r - SEARCH;
  const B = await decode(fileB, idxB, startB, 2 * SEARCH + WIN, r);
  const { lag, score } = xcorr(prewhiten(A.x), prewhiten(B.x));
  // position in B's own timeline: the decoded B ran r times faster, so its samples are B-seconds / r
  const tB = Math.max(0, startB) + ((lag / FS) - B.lead) * r;
  probes.push({ tA, tB: Number(tB.toFixed(3)), score: Number(score.toFixed(1)) });
}
// least squares tB = k * tA + c over the confident probes
const good = probes.filter((p) => p.score >= 8);
const fit = (ps) => {
  const n = ps.length, sx = ps.reduce((s, p) => s + p.tA, 0), sy = ps.reduce((s, p) => s + p.tB, 0);
  const sxx = ps.reduce((s, p) => s + p.tA * p.tA, 0), sxy = ps.reduce((s, p) => s + p.tA * p.tB, 0);
  const k = n > 1 ? (n * sxy - sx * sy) / (n * sxx - sx * sx) : 1 / r;
  return { k, c: (sy - k * sx) / n };
};
const f = good.length >= 2 ? fit(good) : { k: NaN, c: NaN };
const resid = good.map((p) => Math.abs(p.tB - (f.k * p.tA + f.c)));
console.log(JSON.stringify({ ratioSearched: Number(r.toFixed(5)), ratioScore: Number(bestR.score.toFixed(1)), k: Number(f.k.toFixed(6)), offsetSec: Number(f.c.toFixed(3)), maxResidualMs: resid.length ? Math.round(Math.max(...resid) * 1000) : null, probes, confident: good.length, ms: Date.now() - t0 }));
