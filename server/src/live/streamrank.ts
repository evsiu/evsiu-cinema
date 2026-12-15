// Ranks a channel's candidate streams by what they really deliver (round 27). A playlist's advertised bandwidth and
// resolution are often fiction (CNN's default source says 720p at 1.4 Mbps and really carries ~135 kbps), so for channels
// with more than one working stream we download one finished segment of each and score the real bitrate, whether it arrives
// faster than it plays (a source slower than real time can only stutter), and the codec (HEVC is penalised: not every device
// decodes it). The best stream becomes the channel's URL; the others stay as failover.
type Fetch = typeof fetch;

export interface StreamMeasure { ok: boolean; kbps: number; ratio: number; hevc: boolean; height: number; https: boolean; /** the master lists 5.1+ audio (Dolby Digital / Digital Plus, or a 6-channel rendition) */ surround?: boolean; /** the playlist carries #EXT-X-ENDLIST: a recording, not a live edge */ ended?: boolean; /** how many finished segments were timed (ratio is the worst of them) */ samples?: number }

const abs = (rel: string, base: string) => new URL(rel, base).toString();

interface Variant { url: string; bw: number; hevc: boolean; height: number; /** FRAME-RATE, 0 when the master does not say */ fps: number }
export function parseMaster(text: string, base: string): Variant[] {
  const out: Variant[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (!l.startsWith('#EXT-X-STREAM-INF')) continue;
    const next = lines.slice(i + 1).find((x) => x && !x.startsWith('#'));
    if (!next) continue;
    const bw = Number(/BANDWIDTH=(\d+)/.exec(l)?.[1] ?? 0);
    const codecs = /CODECS="([^"]*)"/.exec(l)?.[1] ?? '';
    const height = Number(/RESOLUTION=\d+x(\d+)/.exec(l)?.[1] ?? 0);
    const fps = Number(/FRAME-RATE=([\d.]+)/.exec(l)?.[1] ?? 0);
    out.push({ url: abs(next, base), bw, hevc: /hvc1|hev1|dvh1/i.test(codecs), height, fps });
  }
  return out;
}

/**
 * Rungs a player should never pick: a SMALLER picture that claims as much bandwidth as (or more than) a taller rung of the same codec, at no
 * higher frame rate. Some FAST masters carry one (Love Pets, 12 Dec 2026: 480p at 11.5 Mbit/s beside 1080p at 4.7); hls.js, ExoPlayer and
 * the start-rendition pick all rank by bandwidth, so that 480p rung became the "best" one and a full screen played 480p. A taller rung's
 * higher frame rate keeps the smaller one (720p60 beside 1080p30 is a real choice). Indexes into `vs`.
 */
export function dominatedRungs(vs: Pick<Variant, 'bw' | 'hevc' | 'height' | 'fps'>[]): Set<number> {
  const out = new Set<number>();
  vs.forEach((a, i) => {
    if (!(a.height > 0) || !(a.bw > 0)) return;
    if (vs.some((b, j) => j !== i && b.height > a.height && b.hevc === a.hevc && b.bw > 0 && b.bw <= a.bw && (b.fps || 0) >= (a.fps || 0))) out.add(i);
  });
  return out;
}

/** a master's renditions without the dominated ones (dominatedRungs); a media playlist, or a master where nothing is dominated, comes back as is */
export function usableVariants(text: string, base: string): Variant[] {
  const vs = parseMaster(text, base);
  const bad = dominatedRungs(vs);
  return bad.size ? vs.filter((_, i) => !bad.has(i)) : vs;
}

/** the master playlist text without its dominated renditions (the STREAM-INF line and its URI); anything else comes back untouched */
export function pruneDominated(text: string, base: string): string {
  if (!text.includes('#EXT-X-STREAM-INF')) return text;
  const bad = dominatedRungs(parseMaster(text, base));
  return bad.size ? dropRungs(text, bad) : text;
}

/**
 * Settings → Streaming quality at a fixed step (shared/quality/caps.ts): a live channel's master keeps only the renditions within the step's
 * picture height and bitrate, so every player (hls.js, Safari's native HLS, the Fire TV app's Media3) stays at or under it without a
 * transcode. A rung without a RESOLUTION is judged by its bandwidth (see `fits`). When nothing fits, the smallest rung stays (the channel still
 * plays). A master with one rung, or a media playlist, comes back untouched: there is nothing smaller to pick.
 */
export function capMaster(text: string, base: string, maxHeight: number, maxBw: number): string {
  if (!text.includes('#EXT-X-STREAM-INF')) return text;
  const vs = parseMaster(text, base);
  if (vs.length < 2) return text;
  const labelledFit = (v: Variant) => v.height > 0 && v.height <= maxHeight && (!(v.bw > 0) || v.bw <= maxBw);
  // a rung with no RESOLUTION is judged by bandwidth, and more strictly beside labelled rungs: it may not claim more than the biggest
  // labelled rung that fits (anything more is very likely taller than the step; 15 Dec 2026, ABC News Live played 576p at 480p)
  const ceiling = Math.max(0, ...vs.filter(labelledFit).map((v) => v.bw || 0));
  const anyLabelled = vs.some((v) => v.height > 0);
  // with no labelled rung at all, an unlabelled one must also stay under what a live ladder typically spends on the step's height
  // (15 Dec 2026, Pluto's ABC News Live: five unlabelled rungs, 2.29 Mbit/s fit the 480p step's 3 Mbit/s but was 576p)
  const typical = unlabelledCeiling(maxHeight);
  const fits = (v: Variant) => (v.height > 0 ? labelledFit(v) : v.bw > 0 && v.bw <= maxBw && (anyLabelled ? v.bw <= ceiling : v.bw <= typical));
  const keep = new Set(vs.map((v, i) => (fits(v) ? i : -1)).filter((i) => i >= 0));
  if (!keep.size) {
    const size = (v: Variant) => (v.height > 0 ? v.height : Infinity) * 1e9 + (v.bw > 0 ? v.bw : 0);
    keep.add(vs.reduce((b, v, i) => (size(v) < size(vs[b]!) ? i : b), 0));
  }
  if (keep.size === vs.length) return text;
  return dropRungs(text, new Set(vs.map((_, i) => i).filter((i) => !keep.has(i))));
}

/** the most an UNLABELLED live rung may claim for a picture this tall: a little above common H.264 live ladders (Apple HLS authoring
 *  spec, Pluto/Samsung/Xumo masters measured 12-15 Dec: 432p ~0.8-1.2, 480p ~1.0-1.6, 576p ~2.0-2.3, 720p ~2.5-4.5, 1080p ~4.5-8 Mbit/s) */
export function unlabelledCeiling(maxHeight: number): number {
  const steps: [number, number][] = [[360, 1.1e6], [480, 1.7e6], [720, 4.6e6], [1080, 8.5e6], [1440, 14e6], [2160, 25e6]];
  for (const [h, bw] of steps) if (maxHeight <= h) return bw;
  return Infinity;
}

/** the master without the nth STREAM-INF rungs in `drop` (parseMaster order); everything else (rendition groups, tags) stays */
function dropRungs(text: string, drop: Set<number>): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let n = -1;
  for (let k = 0; k < lines.length; k++) {
    const l = lines[k]!;
    if (l.startsWith('#EXT-X-STREAM-INF')) {
      const uriIdx = lines.findIndex((x, j) => j > k && x && !x.startsWith('#'));
      if (uriIdx < 0) { out.push(l); continue; }
      n++;
      if (!drop.has(n)) out.push(...lines.slice(k, uriIdx + 1));
      k = uriIdx;
      continue;
    }
    out.push(l);
  }
  return out.join('\n');
}

function parseMedia(text: string, base: string): { segs: { url: string; dur: number }[]; ended: boolean } {
  const segs: { url: string; dur: number }[] = [];
  let dur = 0;
  for (const l of text.split(/\r?\n/)) {
    if (l.startsWith('#EXTINF:')) dur = Number.parseFloat(l.slice(8)) || 0;
    else if (l && !l.startsWith('#')) { segs.push({ url: abs(l, base), dur }); dur = 0; }
  }
  return { segs, ended: text.includes('#EXT-X-ENDLIST') };
}

const get = async (f: Fetch, url: string, ms: number) => f(url, { signal: AbortSignal.timeout(ms), redirect: 'follow', headers: { 'user-agent': 'evsiu-cinema/iptv-rank' } });

/** does a master playlist offer 5.1 or better sound? (EXT-X-MEDIA CHANNELS="6", or ac-3 / ec-3 in the CODECS) */
export function hasSurround(master: string): boolean {
  for (const m of master.matchAll(/CHANNELS="(\d+)/g)) if (Number(m[1]) >= 6) return true;
  return /CODECS="[^"]*\b(ac-3|ec-3)\b/i.test(master);
}

/** true when every rendition of a master playlist is HEVC (a media playlist or an unreadable one counts as not HEVC) */
export function hevcOfMaster(text: string, base: string): boolean {
  if (!text.includes('#EXT-X-STREAM-INF')) return false;
  const vs = parseMaster(text, base);
  return vs.length > 0 && vs.every((v) => v.hevc);
}

/** the tallest rendition a master playlist lists (0 for a media playlist or no RESOLUTION tags) */
export function topHeightOfMaster(text: string, base: string): number {
  if (!text.includes('#EXT-X-STREAM-INF')) return 0;
  return parseMaster(text, base).reduce((m, v) => Math.max(m, v.height), 0);
}

/** some good sources answer their master slowly (CNN's CloudFront ladder took 10.7 s from the NAS): 8 s scored the best CNN stream 0 */
const PLAYLIST_MS = 15_000;
/** a failed measurement is retried once and trusted only briefly, so one slow or dropped answer cannot pin a channel to a worse source for 6 h */
const FAIL_TTL_MS = 20 * 60_000;

/** download one finished segment of the variant we would actually play (best one up to 6 Mbps) and time it */
export async function measureStream(url: string, f: Fetch = fetch, now: () => number = Date.now): Promise<StreamMeasure> {
  const bad: StreamMeasure = { ok: false, kbps: 0, ratio: 99, hevc: false, height: 0, https: url.startsWith('https') };
  try {
    let r = await get(f, url, PLAYLIST_MS);
    if (!r.ok) return bad;
    let text = await r.text();
    let base = r.url || url;
    let hevc = false;
    let height = 0;
    let surround = false;
    if (text.includes('#EXT-X-STREAM-INF')) {
      const vs = usableVariants(text, base).filter((v) => v.bw > 0).sort((a, b) => b.bw - a.bw);
      // the picture we would really play: the best H.264 rendition up to 25 Mbps (live always plays H.264), else the best of any codec
      const v = vs.find((x) => !x.hevc && x.bw <= 25_000_000) ?? vs.find((x) => x.bw <= 25_000_000) ?? vs[vs.length - 1];
      surround = hasSurround(text);
      if (!v) return bad;
      hevc = v.hevc;
      height = v.height;
      r = await get(f, v.url, PLAYLIST_MS);
      if (!r.ok) return bad;
      text = await r.text();
      base = r.url || v.url;
    }
    const { segs, ended } = parseMedia(text, base);
    if (segs.length < 2) return bad;
    // finished segments (the newest may still be written), still on the server: the one before the newest first, then the
    // two before it. One sample is luck: a source that is fast once and slow the next pauses a player. The bitrate is the
    // mean, the delivery ratio the WORST sample (a live stream has to keep up on its worst segment, not its average one).
    const picks = ended ? [1, 2, 3].map((k) => segs[Math.min(k, segs.length - 1)]!) : [2, 3, 4].map((k) => segs[segs.length - k]).filter((x): x is { url: string; dur: number } => !!x);
    let bytes = 0;
    let durSum = 0;
    let worst = 0;
    let got = 0;
    for (const s of picks) {
      try {
        const t0 = now();
        const sr = await get(f, s.url, 20_000);
        if (!sr.ok) { if (got === 0) return bad; continue; }
        const body = new Uint8Array(await sr.arrayBuffer());
        const secs = Math.max(0.2, (now() - t0) / 1000);
        const dur = s.dur || 6;
        if (body.length < 4000) { if (got === 0) return bad; continue; }
        bytes += body.length; durSum += dur; worst = Math.max(worst, secs / dur); got++;
      } catch { if (got === 0) return bad; }
    }
    if (got === 0) return bad;
    return { ok: true, kbps: Math.round((bytes * 8) / durSum / 1000), ratio: worst, hevc, height, https: url.startsWith('https'), ended, surround, samples: got };
  } catch {
    return bad;
  }
}

/** higher is better; 0 = unusable */
export function streamScore(m: StreamMeasure): number {
  if (!m.ok) return 0;
  // headroom (1 / ratio): 2.9x+ is comfortable, 2x is the floor for a stream we call smooth, below that it will pause sooner or later
  const speed = m.ratio <= 0.35 ? 1 : m.ratio <= 0.5 ? 0.7 : m.ratio <= 0.8 ? 0.15 : m.ratio <= 1 ? 0.05 : 0.001;
  // delivery first (a source slower than real time stutters), then the picture: bitrate up to 16 Mbps, a lift for 1080p and above, and for 5.1 sound
  const bitrate = Math.min(m.kbps, 16_000);
  const picture = 1 + Math.min(m.height, 2160) / 2160 * 0.4;
  return bitrate * picture * speed * (m.hevc ? 0.3 : 1) * (m.https ? 1 : 0.9) * (m.ended ? 0.3 : 1) * (m.surround ? 1.15 : 1);
}

/** measure every candidate (bounded concurrency + time budget) and return them best first; unmeasured ones keep their order at the end */
export async function rankStreams(groups: string[][], f: Fetch = fetch, opts: { concurrency?: number; budgetMs?: number; cache?: Map<string, { score: number; at: number }>; ttlMs?: number; now?: () => number; /** group indexes measured before all others (major channels), so the time budget never runs out on them */ first?: Set<number> } = {}): Promise<{ ranked: string[][]; measured: number; scores: Map<string, number> }> {
  const now = opts.now ?? Date.now;
  const cache = opts.cache ?? new Map<string, { score: number; at: number }>();
  const ttl = opts.ttlMs ?? 6 * 3600_000;
  const deadline = now() + (opts.budgetMs ?? 5 * 60_000);
  const order = groups.map((g, k) => ({ g, k })).filter((x) => x.g.length > 1).sort((a, b) => Number(opts.first?.has(b.k) ?? false) - Number(opts.first?.has(a.k) ?? false));
  const fresh = (u: string): boolean => { const c = cache.get(u); return !!c && c.at > now() - (c.score > 0 ? ttl : FAIL_TTL_MS); };
  const jobs = [...new Set(order.flatMap((x) => x.g))].filter((u) => !fresh(u));
  let i = 0;
  let measured = 0;
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 8, jobs.length) }, async () => {
    while (i < jobs.length && now() < deadline) {
      const u = jobs[i++]!;
      let m = await measureStream(u, f, now);
      if (!m.ok) m = await measureStream(u, f, now);
      cache.set(u, { score: streamScore(m), at: now() });
      measured++;
    }
  }));
  const scores = new Map([...cache].map(([u, v]) => [u, v.score]));
  const ranked = groups.map((g) => (g.length < 2 ? g : [...g].map((u, k) => ({ u, k })).sort((a, b) => (cache.has(b.u) ? cache.get(b.u)!.score : -1) - (cache.has(a.u) ? cache.get(a.u)!.score : -1) || a.k - b.k).map((x) => x.u)));
  return { ranked, measured, scores };
}
