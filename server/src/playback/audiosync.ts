// How a second copy's audio (another release, another language) lines up with the library copy: tB = k * tA + c.
//
// The music and effects are the same in every dub; the dialogue is not. Waveform cross-correlation (GCC-PHAT on the first difference, so
// shared transients win over loud dialogue) still peaks where the shared sound lines up. The speed k is chosen among the known film
// speed-ups (PAL 25 vs 23.976, 24 vs 23.976) from three spread probes; eight probes over the film are then fitted to one line, keeping only
// the probes that agree within 80 ms. A result is used only when at least 5 of 8 agree within 40 ms (`ok`); anything else (another cut,
// a different film) is refused.
//
// Measured 10 Dec 2026: Frankenweenie library copy (Disney+ WEB) vs a Blu-ray MULTi release: French k 1, +0.925 s, 1 ms residual, 7/8;
// spot checks within 5 ms at 10 / 45 / 80 min. Synthetic shift / PAL / cut / unrelated-noise cases in tests/unit/audiosync.test.ts.
// 1-2.5 min per pair on the NAS: run ahead of time, never at a language switch. scripts/lang/sync.mjs is the same algorithm as a CLI.
import { spawn } from 'node:child_process';

export const SYNC_FS = 4000;
const WIN = 20;
const SEARCH = 60;

/** decoded mono samples at SYNC_FS from `start` (seconds, clamped at 0) for `len` seconds, played `ratio` times faster */
export type Decode = (file: string, stream: string, start: number, len: number, ratio: number) => Promise<Float32Array>;

export function ffmpegDecode(bin = 'ffmpeg', limitMs = 180_000): Decode {
  return (file, stream, start, len, ratio) =>
    new Promise((res, rej) => {
      const af = ratio === 1 ? `aresample=${SYNC_FS}` : `aresample=48000,asetrate=${Math.round(48000 * ratio)},aresample=${SYNC_FS}`;
      const p = spawn(bin, ['-v', 'error', '-nostdin', '-ss', String(Math.max(0, start)), '-t', String(len), '-i', file, '-map', `0:${stream}`, '-ac', '1', '-af', af, '-f', 'f32le', '-'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: limitMs, killSignal: 'SIGKILL' });
      const chunks: Buffer[] = [];
      p.stdout.on('data', (c: Buffer) => chunks.push(c));
      p.on('error', rej);
      p.on('close', (code, signal) => {
        if (signal) return rej(new Error('ffmpeg took too long'));
        if (code !== 0 && !chunks.length) return rej(new Error(`ffmpeg ${code}`));
        const b = Buffer.concat(chunks);
        const out = new Float32Array(Math.floor(b.length / 4));
        for (let i = 0; i < out.length; i++) out[i] = b.readFloatLE(i * 4);
        res(out);
      });
    });
}

function fft(re: Float64Array, im: Float64Array, inv: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inv ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci;
        const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

const diff = (x: Float32Array): Float64Array => {
  const y = new Float64Array(x.length);
  for (let i = 1; i < x.length; i++) y[i] = x[i]! - x[i - 1]!;
  return y;
};

/** best lag (samples) of a inside b, with a peak-to-mean score (GCC-PHAT) */
export function xcorr(a: Float64Array, b: Float64Array): { lag: number; score: number } {
  let n = 1;
  while (n < a.length + b.length) n <<= 1;
  const ar = new Float64Array(n);
  const ai = new Float64Array(n);
  const br = new Float64Array(n);
  const bi = new Float64Array(n);
  ar.set(a);
  br.set(b);
  fft(ar, ai, false);
  fft(br, bi, false);
  for (let i = 0; i < n; i++) {
    const r = br[i]! * ar[i]! + bi[i]! * ai[i]!;
    const im = bi[i]! * ar[i]! - br[i]! * ai[i]!;
    const m = Math.hypot(r, im) || 1;
    br[i] = r / m;
    bi[i] = im / m;
  }
  fft(br, bi, true);
  const valid = b.length - a.length;
  let best = 0;
  let at = 0;
  let sum = 0;
  for (let i = 0; i <= valid; i++) {
    const v = br[i]!;
    sum += Math.abs(v);
    if (v > best) {
      best = v;
      at = i;
    }
  }
  return { lag: at, score: best / (sum / (valid + 1) || 1) };
}

export interface SyncProbe {
  tA: number;
  tB: number;
  score: number;
  used: boolean;
}
export interface SyncVerify {
  /** dense check points over the whole film (every few minutes) */
  points: number;
  /** points with a clear correlation peak (silence and pure-dialogue stretches have none) */
  confident: number;
  /** the worst and the 95th-percentile distance of a confident point from the line */
  maxMs: number | null;
  p95Ms: number | null;
  /** the first confident point off the line by more than VERIFY_TOL_MS (another cut, a missing or extra scene) */
  offAt?: number;
  /** confident points cover the film from this fraction to that one */
  span: [number, number];
}
export interface SyncResult {
  ok: boolean;
  /** why a line was refused (several probes disagree, another cut, too little to judge) */
  why?: string;
  verify?: SyncVerify;
  k: number;
  c: number;
  maxResidualMs: number | null;
  agree: number;
  probes: SyncProbe[];
  ms: number;
}

/** line up B (fileB, streamB) with A (fileA, streamA) of duration durA seconds */
export async function findSync(a: { file: string; stream: string; durationSec: number }, b: { file: string; stream: string }, decode: Decode = ffmpegDecode(), now = Date.now): Promise<SyncResult> {
  const t0 = now();
  const points = [0.08, 0.2, 0.32, 0.44, 0.56, 0.68, 0.8, 0.92].map((f) => Math.round(a.durationSec * f));
  /** B searched ±`near` s around where it should be (±SEARCH while nothing is known yet) */
  const probe = async (tA: number, r: number, at = tA * r, near = SEARCH) => {
    const A = await decode(a.file, a.stream, tA, WIN, 1);
    const startB = at - near * r;
    const B = await decode(b.file, b.stream, startB, 2 * near + WIN, r);
    const { lag, score } = xcorr(diff(A), diff(B));
    return { tA, tB: Math.max(0, startB) + (lag / SYNC_FS) * r, score };
  };
  /** 3 wide probes at one speed: how well they score, and whether they already agree on one offset */
  const family = async (r: number) => {
    const ps = await Promise.all([points[1]!, points[3]!, points[5]!].map((tA) => probe(tA, r)));
    const score = ps.reduce((s, p) => s + Math.min(p.score, 40), 0);
    const conf = ps.filter((p) => p.score >= 6);
    const offs = conf.map((p) => p.tB - r * p.tA);
    const agree = conf.length >= 2 && Math.max(...offs) - Math.min(...offs) <= 0.08 * 2;
    return { r, ps, score, agree };
  };
  // the second copy streams from Usenet, so read as little of it as possible: same speed first (most copies), the PAL families only
  // when the 3 wide probes at 1x don't already agree on one offset (live 14 Dec, Spider-Verse 4K vs a Castellano 1080p: 3 families x 3
  // + 8 wide probes + the dense pass read 92 windows; this order reads 3 wide + 5 narrow + the dense pass)
  let best = await family(SEARCH_RATIOS[0]!);
  if (!best.agree)
    for (const r of SEARCH_RATIOS.slice(1)) {
      const f = await family(r);
      if (f.score > best.score) best = f;
      if (f.agree) break;
    }
  const r = best.r;
  // with an offset known, the other 5 probes only search ±3 s around it (an independent check: each must still find its own match)
  const seed = best.agree ? best.ps.filter((p) => p.score >= 6) : [];
  const c0 = seed.length ? seed.reduce((s, p) => s + (p.tB - r * p.tA), 0) / seed.length : undefined;
  const probes: { tA: number; tB: number; score: number }[] = [];
  for (const tA of points) {
    const done = best.ps.find((p) => p.tA === tA);
    probes.push(done ?? (c0 !== undefined ? await probe(tA, r, r * tA + c0, 3) : await probe(tA, r)));
  }
  const conf = probes.filter((p) => p.score >= 6);
  let inl: typeof probes = [];
  for (let i = 0; i < conf.length; i++)
    for (let j = i + 1; j < conf.length; j++) {
      const k = (conf[j]!.tB - conf[i]!.tB) / (conf[j]!.tA - conf[i]!.tA);
      if (Math.abs(k / r - 1) > 0.002) continue;
      const c = conf[i]!.tB - k * conf[i]!.tA;
      const on = conf.filter((p) => Math.abs(p.tB - (k * p.tA + c)) <= 0.08);
      if (on.length > inl.length) inl = on;
    }
  let k = NaN;
  let c = NaN;
  if (inl.length >= 2) {
    const n = inl.length;
    const sx = inl.reduce((s, p) => s + p.tA, 0);
    const sy = inl.reduce((s, p) => s + p.tB, 0);
    const sxx = inl.reduce((s, p) => s + p.tA * p.tA, 0);
    const sxy = inl.reduce((s, p) => s + p.tA * p.tB, 0);
    k = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    c = (sy - k * sx) / n;
  }
  const resid = inl.map((p) => Math.abs(p.tB - (k * p.tA + c)));
  const maxResidualMs = resid.length ? Math.round(Math.max(...resid) * 1000) : null;
  const lineOk = inl.length >= 5 && maxResidualMs !== null && maxResidualMs <= 40;
  // a line that 5 of 8 probes agree on can still be wrong for part of the film (a scene added or cut in one release): every confident
  // point of a dense pass over the whole film must sit on it (Edison, 14 Dec: "perfectly lines up, no issues ever")
  const verify = lineOk ? await verifySync(a, b, k, c, decode) : undefined;
  const why = !lineOk ? `probes disagree (${inl.length}/8 on one line${maxResidualMs !== null ? `, ${maxResidualMs} ms` : ''})` : verifyWhy(verify!);
  return {
    ok: lineOk && !why,
    ...(why ? { why } : {}),
    ...(verify ? { verify } : {}),
    k,
    c,
    maxResidualMs,
    agree: inl.length,
    probes: probes.map((p) => ({ ...p, used: inl.includes(p) })),
    ms: now() - t0,
  };
}

export const SEARCH_RATIOS = [1, 25 / 23.976, 23.976 / 25];
/** a confident dense point farther than this from the line refuses the copy (lip sync is noticed from about 45 ms of audio lead) */
export const VERIFY_TOL_MS = 40;
/** seconds of each side per dense point: shorter than the 20 s search windows (the place is known to ±3 s), so both copies, which
 * stream from Usenet, are read less; override with SYNC_VERIFY_WIN for measurements */
export const VERIFY_WIN = Number(process.env.SYNC_VERIFY_WIN) || 12;
/** at least this share of the dense points must be confident, and they must cover the film from start to end */
export const VERIFY_MIN_CONFIDENT = 0.6;

function verifyWhy(v: SyncVerify): string | undefined {
  if (v.offAt !== undefined) return `off the line at ${Math.round(v.offAt)} s (another cut?)`;
  if (v.confident < Math.max(6, Math.ceil(v.points * VERIFY_MIN_CONFIDENT))) return `too few clear points (${v.confident}/${v.points})`;
  if (v.span[0] > 0.15 || v.span[1] < 0.85) return `clear points only from ${Math.round(v.span[0] * 100)} % to ${Math.round(v.span[1] * 100)} %`;
  return undefined;
}

/**
 * Checks a found line tB = k * tA + c over the whole film: a point every few minutes (at most 30, from 1 min in to 1 min before the end),
 * each searched only ±3 s around where the line puts it (little of the second copy is read).
 */
export async function verifySync(a: { file: string; stream: string; durationSec: number }, b: { file: string; stream: string }, k: number, c: number, decode: Decode = ffmpegDecode()): Promise<SyncVerify> {
  const D = a.durationSec;
  const edge = Math.min(60, D * 0.05);
  const n = Math.max(8, Math.min(30, Math.round((D - 2 * edge) / 240)));
  const pts = Array.from({ length: n }, (_, i) => edge + ((D - 2 * edge - VERIFY_WIN) * i) / (n - 1));
  const NEAR = 3;
  const out: { tA: number; off: number; score: number }[] = [];
  for (const tA of pts) {
    const A = await decode(a.file, a.stream, tA, VERIFY_WIN, 1);
    const at = k * tA + c - NEAR * k;
    const B = await decode(b.file, b.stream, at, VERIFY_WIN + 2 * NEAR, k);
    const { lag, score } = xcorr(diff(A), diff(B));
    const tB = Math.max(0, at) + (lag / SYNC_FS) * k;
    out.push({ tA, off: tB - (k * tA + c), score });
  }
  const conf = out.filter((p) => p.score >= 6);
  const errs = conf.map((p) => Math.abs(p.off) * 1000).sort((x, y) => x - y);
  const off = conf.find((p) => Math.abs(p.off) * 1000 > VERIFY_TOL_MS);
  return {
    points: n,
    confident: conf.length,
    maxMs: errs.length ? Math.round(errs[errs.length - 1]!) : null,
    p95Ms: errs.length ? Math.round(errs[Math.min(errs.length - 1, Math.floor(errs.length * 0.95))]!) : null,
    ...(off ? { offAt: off.tA } : {}),
    span: conf.length ? [conf[0]!.tA / D, (conf[conf.length - 1]!.tA + VERIFY_WIN) / D] : [1, 0],
  };
}
