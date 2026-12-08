// Models behind ESTIMATES.md (round 8) that are not the start-path simulation itself: request → playable, capacity,
// library scale. Pure functions; every constant is an assumption and is listed in ASSUMPTIONS (ESTIMATES.md prints it).
import { CLASSES, CLASSES_8K, DEFAULT_USENET, Rng, headBytesFor, quantile, usenetIngestMbps, TAIL_BYTES } from './startpath';

export interface Assumption {
  what: string;
  value: string;
  basis: string;
}

export const ASSUMPTIONS: Assumption[] = [
  { what: 'Line', value: '223 Mbps median, 22 Mbps evening p10; 18 Mbps upload', basis: 'round-6 measurements on the T-Mobile line (RAM-CACHE.md / ROUND7)' },
  { what: 'Usenet', value: '20 connections, 46 ms RTT, ~700 KB articles, ≤ 60 Mbps per connection', basis: 'shared/sim/startpath.ts DEFAULT_USENET (provider values are estimates)' },
  { what: 'Seerr → Radarr/Sonarr', value: 'auto-approve, request sent in 1–3 s', basis: 'Seerr sends on approval; judgment' },
  { what: 'Indexer search (Prowlarr, ~4 indexers)', value: 'log-normal, median 6 s, p95 ≈ 20 s', basis: 'judgment from typical indexer API latency; unmeasured here' },
  { what: 'NzbDav "download"', value: 'median 12 s (NZB fetch + article STAT sample + virtual file), p95 ≈ 45 s; 12 % of grabs fail (missing articles) and the next release is tried', basis: 'NzbDav streams instead of downloading; failure rate is a judgment for recent releases' },
  { what: 'Radarr/Sonarr completed-download check', value: 'uniform 0–60 s', basis: 'the *arr "Check For Finished Download" interval is 1 min' },
  { what: 'Import + probe', value: '1–5 s symlink import + 2–8 s ffprobe of the virtual file (header from Usenet)', basis: 'judgment' },
  { what: 'Jellyfin refresh', value: 'median 10 s (Connect → library refresh → item visible), p95 ≈ 30 s', basis: 'judgment; real-time monitoring is off for the on-demand library (deploy/SETTINGS.md)' },
  { what: 'BFF sees it', value: '0–15 s (the client polls /api/status with back-off)', basis: 'web/src/data/live/LiveSource.ts' },
  { what: 'Torrent', value: 'peer discovery 10–90 s; swarm rate large ≥ 50 seeds 150 Mbps, medium 10–50 seeds 50 Mbps, small < 10 seeds 8 Mbps (log-normal σ 0.5); WireGuard (Mullvad) overhead 5 %', basis: 'judgment; the whole file must finish before import' },
  { what: 'QSV transcode (i5-1235U, Iris Xe 80 EU)', value: '4K HEVC 10-bit HDR → 1080p with VPP tone mapping ≈ 100 fps aggregate; 1080p → 720p H.264 ≈ 260 fps; 1080p → 1080p 8 Mbps HEVC ≈ 200 fps', basis: 'ESTIMATE — community Jellyfin/QSV numbers for Alder Lake low-power encoders, not measured on this NAS. Streams = aggregate fps ÷ 24 × 0.8 safety' },
  { what: 'Library mix', value: '60 % 1080p WEB-DL, 25 % 4K WEB-DL, 15 % 4K remux', basis: 'judgment from the round-6 quality profiles' },
  { what: 'Head-store candidates', value: 'per profile ≈ 25 (Continue ≤ 12, next episodes, My List top 5, hero 6), 30 % shared between profiles, + 20 dwell entries/day kept 2 days', basis: 'server/src/catalog/catalog.ts candidate refresh' },
  { what: 'Progress ledger', value: '≈ 300 B per (profile, title) row incl. index; each profile starts 30 % of the library (capped at 600 titles)', basis: 'shared/ledger.ts row + SQLite overhead (estimate)' },
];

// ---------------------------------------------------------------- request → playable
export interface RequestEstimate {
  path: 'usenet' | 'torrent-large' | 'torrent-medium' | 'torrent-small';
  label: string;
  cls: string;
  p50Sec: number;
  p95Sec: number;
}

const ln = (rng: Rng, median: number, sigma: number) => rng.logNormal(median, sigma);
const uni = (rng: Rng, a: number, b: number) => a + (b - a) * rng.next();

/** Monte Carlo over the stages listed in ASSUMPTIONS */
export function requestToPlayable(runs = 4000, seed = 42): RequestEstimate[] {
  const out: RequestEstimate[] = [];
  const classes = [CLASSES[0], CLASSES[1], CLASSES[2]];
  const common = (rng: Rng) => uni(rng, 1, 3) + ln(rng, 6, 0.75) + uni(rng, 1, 3);
  const tail = (rng: Rng) => uni(rng, 0, 60) + uni(rng, 1, 5) + uni(rng, 2, 8) + ln(rng, 10, 0.65) + uni(rng, 0, 15);
  for (const cls of classes) {
    const rng = new Rng(seed + cls.avgMbps);
    const xs: number[] = [];
    for (let r = 0; r < runs; r++) {
      let t = common(rng) + ln(rng, 12, 0.8);
      // a failed grab: Radarr marks it failed and grabs the next release
      while (rng.next() < 0.12) t += uni(rng, 5, 20) + ln(rng, 12, 0.8);
      xs.push(t + tail(rng));
    }
    out.push({ path: 'usenet', label: 'Usenet via NzbDav (streamable as soon as imported)', cls: cls.id, p50Sec: quantile(xs, 0.5), p95Sec: quantile(xs, 0.95) });
    const sizeBits = cls.avgMbps * 1e6 * cls.durationSec;
    for (const [path, label, mbps] of [
      ['torrent-large', 'Torrent, large swarm (≥ 50 seeds)', 150],
      ['torrent-medium', 'Torrent, medium swarm (10–50 seeds)', 50],
      ['torrent-small', 'Torrent, small swarm (< 10 seeds)', 8],
    ] as const) {
      const ys: number[] = [];
      for (let r = 0; r < runs; r++) {
        const rate = Math.min(223 * 0.95, ln(rng, mbps, 0.5)) * 1e6;
        ys.push(common(rng) + uni(rng, 10, 90) + sizeBits / rate + tail(rng));
      }
      out.push({ path, label, cls: cls.id, p50Sec: quantile(ys, 0.5), p95Sec: quantile(ys, 0.95) });
    }
  }
  return out;
}

// ---------------------------------------------------------------- capacity
export interface Capacity {
  lan: { cls: string; label: string; avgMbps: number; peakMbps: number; coldStreams: number; localStreams: number; limit: string }[];
  remote: { uploadMbps: number; perStreamMbps: number; streams: number };
  transcode: { job: string; aggregateFps: number; streams: number }[];
  apiPerDay: { what: string; calls: string }[];
}

export function capacity(o: { lineMbps?: number; conns?: number; nicMbps?: number; uploadMbps?: number; remoteMbps?: number } = {}): Capacity {
  const line = o.lineMbps ?? 223;
  const conns = o.conns ?? DEFAULT_USENET.conns;
  const nic = o.nicMbps ?? 940;
  const ingest = usenetIngestMbps(line, { conns });
  const lan = [...CLASSES, ...CLASSES_8K].map((c) => {
    // from Usenet: each stream needs its average with 25 % headroom for VBR peaks (the warmer reads ahead)
    const cold = Math.floor(ingest / (c.avgMbps * 1.25));
    // from NVMe/kept files: the NAS's gigabit port at the peak bitrate
    const local = Math.floor((nic * 0.9) / c.peakMbps);
    return { cls: c.id, label: c.label, avgMbps: Math.round(c.avgMbps * 10) / 10, peakMbps: c.peakMbps, coldStreams: cold, localStreams: local, limit: `Usenet ingest ≈ ${ingest.toFixed(0)} Mbps (${conns} connections) shared; NAS NIC ${nic} Mbps` };
  });
  const upload = o.uploadMbps ?? 18;
  const per = o.remoteMbps ?? 8;
  const transcode = [
    { job: '4K HEVC 10-bit HDR → 1080p HEVC/H.264, VPP tone mapping', aggregateFps: 100 },
    { job: '1080p → 1080p HEVC 8 Mbps (remote)', aggregateFps: 200 },
    { job: '1080p → 720p H.264 4 Mbps', aggregateFps: 260 },
  ].map((t) => ({ ...t, streams: Math.floor((t.aggregateFps / 24) * 0.8) }));
  return {
    lan,
    remote: { uploadMbps: upload, perStreamMbps: per, streams: Math.floor((upload * 0.95) / per) },
    transcode,
    apiPerDay: [
      { what: 'Indexer RSS (Prowlarr → each *arr, 15 min)', calls: '96 per indexer per *arr instance (4 instances → 384 per indexer)' },
      { what: 'Indexer searches', calls: '1 per indexer per request + 1 per failed grab; pre-warm budget 20/day → ≤ ~100 per indexer' },
      { what: 'Seerr (BFF, cached 2–10 min)', calls: '≈ 2–4 k/day for 5 active profiles (catalog rows, status polls); Seerr is local, no external quota' },
      { what: 'TMDB via Seerr', calls: 'Seerr caches; TMDB allows ~50 req/s per IP — not a constraint' },
    ],
  };
}

// ---------------------------------------------------------------- library scale
export interface ScaleRow {
  titles: number;
  profiles: number;
  ledgerRows: number;
  ledgerMB: number;
  headCandidates: number;
  headStoreGB: number;
  ramWarmGB: number;
  ramWarmAiOnGB: number;
  jellyfinScanMin: string;
  rowsMergeMs: string;
}

const MIX = [
  { cls: CLASSES[0], share: 0.6 },
  { cls: CLASSES[1], share: 0.25 },
  { cls: CLASSES[2], share: 0.15 },
];
/** average head + tail per title for the library mix (bytes) */
export const avgHeadBytes = MIX.reduce((n, m) => n + m.share * (headBytesFor(Math.min(120, m.cls.peakMbps)) + TAIL_BYTES), 0);

export function libraryScale(o: { titles?: number[]; profiles?: number[]; ramAiOffGB?: number; ramAiOnGB?: number; mergeMs?: Record<number, number> } = {}): ScaleRow[] {
  const out: ScaleRow[] = [];
  for (const titles of o.titles ?? [50, 500, 5000])
    for (const profiles of o.profiles ?? [1, 5, 20]) {
      const ledgerRows = profiles * Math.min(600, Math.round(titles * 0.3));
      const perProfile = 25;
      const cands = Math.min(titles, Math.round(perProfile + (profiles - 1) * perProfile * 0.7) + 40);
      const headStoreGB = (cands * avgHeadBytes) / 1e9;
      out.push({
        titles, profiles, ledgerRows, ledgerMB: Math.round(((ledgerRows * 300) / 1e6) * 100) / 100, headCandidates: cands, headStoreGB: Math.round(headStoreGB * 10) / 10,
        ramWarmGB: Math.round(Math.min(headStoreGB, o.ramAiOffGB ?? 42) * 10) / 10, ramWarmAiOnGB: Math.round(Math.min(headStoreGB, o.ramAiOnGB ?? 24) * 10) / 10,
        // incremental scan ≈ 30 ms per unchanged item; a full re-probe of new items through rclone 2–8 s each
        jellyfinScanMin: titles <= 50 ? '< 1 min' : `${Math.max(1, Math.round((titles * 0.03) / 60))}–${Math.max(2, Math.round((titles * 0.1) / 60))} min (incremental)`,
        rowsMergeMs: o.mergeMs?.[titles] !== undefined ? `${o.mergeMs[titles].toFixed(1)} ms` : 'not measured',
      });
    }
  return out;
}
