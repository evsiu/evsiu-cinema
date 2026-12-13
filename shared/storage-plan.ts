// The playback storage plan: how much disk and memory the caches that make play, re-open, resume and jumps fast may
// use, worked out from the machine (free disk, memory, line speed, Usenet connections) and turned into the settings each
// service reads. One file for the installer (run by Node with type stripping, deploy/home/plan.mjs), the server
// (Settings > Setup > Storage and speed) and the page's live estimates. No imports: Node runs it as it is.
//
// The knobs that change what people feel (everything else is fixed at the value measured best, 13 Dec 2026):
//   openingsGb  title openings kept: the first minutes (and, with pins, the resume point) of titles already opened,
//               so re-opening one starts at once. With AltMount pins (evsiu build): pin_gb, ~1 GB a title
//               (first 800 MB + last 16 MB + 200 MB at the resume point), kept keepDays. Without: the app's own
//               opening store (HEADSTORE_GB), ~0.23 GB a title (45 s + the last 32 MB).
//   recentGb    recently played pieces (AltMount segment cache): rewinds and re-watched scenes never go back to Usenet.
//   streamGb    streaming cache (rclone): what plays now plus background fills of titles in progress; one fill may use
//               a quarter of it (PR 264).
//   parts       pieces fetched side by side from Usenet for anything not cached (rclone read streams): the cold start /
//               jump time. Costs memory (~0.4 GB a part) and Usenet connections (~2.5 a part).
//   keepDays    how long an opening stays (pins only).
// Fixed: rclone 4 MB pieces (beat 2/8/32 MB), read-ahead 256 MB, AltMount queue poll 1 s, recent cache expiry 48 h.

export interface Machine {
  /** disk the caches may come out of, GB: free space now plus what the current plan's caches may already hold */
  freeGb: number;
  ramGb: number;
  /** the internet line, megabits per second (unknown: not counted as a limit) */
  lineMbps?: number;
  /** Usenet connections the provider plan allows this server to use */
  connections: number;
  /** AltMount build with pinned openings (evsiu.11+) */
  pins: boolean;
}

export interface Plan {
  openingsGb: number;
  recentGb: number;
  streamGb: number;
  parts: number;
  keepDays: number;
}

export type Knob = keyof Plan;

export const KNOBS: Record<Knob, { min: number; max: number; step: number }> = {
  openingsGb: { min: 0, max: 500, step: 5 },
  recentGb: { min: 0, max: 500, step: 5 },
  streamGb: { min: 10, max: 1000, step: 5 },
  parts: { min: 1, max: 16, step: 1 },
  keepDays: { min: 1, max: 90, step: 1 },
};

// measured 13 Dec 2026 on Edison's server (prewarm-zombies / play-speed-13dec): 8 parts of 4 MB read 64 MB cold in
// 4.9 s (~13 MB/s), one reader 2-3.6 MB/s; warm start 2.2 s, warm resume 2.5 s, warm jump 2.0 s (PR 246 re-time)
const PART_MBPS = 1.65; // megabytes per second one part reads from Usenet
const ONE_READER_MBPS = 2.5;
const PIECE_MB = 26; // first video piece of a 4K title (~35 Mbit/s, 6 s)
const BITRATE_MBPS = 4.4; // megabytes per second of 4K playback
const WARM = { start: 2.2, resume: 2.5, jump: 2.0 };
const PIN_TITLE_GB = 0.8 + 0.016 + 0.2;
const HEAD_TITLE_GB = (45 * BITRATE_MBPS + 32) / 1000;
const BASE_RAM_GB = 6; // Jellyfin, the app, the *arrs, Seerr at their usual peak
const ALTMOUNT_RAM_GB = 1.25;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const round = (x: number, step: number) => Math.round(x / step) * step;

/** rclone's memory cap for a part count: the 13 Dec choice is 8 parts = 4 GB (256 MB read-ahead ~1 GB per reader) */
export const rcloneMemGb = (parts: number): number => clamp(Math.ceil(1 + parts * 0.375), 1, 8);

/** the plan this machine should start with */
export function recommend(m: Machine): Plan {
  // about a fifth of the free disk, never so little that a 4K title can't fill, never past 300 GB (more stops helping)
  const budget = clamp(round(Math.max(0, m.freeGb) * 0.22, 10), 30, 300);
  const lineMBps = m.lineMbps ? m.lineMbps / 8 : Infinity;
  let parts = 8;
  parts = Math.min(parts, Math.max(1, Math.floor(m.connections / 2.5)));
  if (m.ramGb < 8) parts = Math.min(parts, 2);
  else if (m.ramGb < 12) parts = Math.min(parts, 4);
  // more parts than the line can carry only queue up behind each other
  parts = Math.min(parts, Math.max(2, Math.ceil((lineMBps * 0.9) / PART_MBPS)));
  return {
    openingsGb: round(budget * 0.27, 5),
    recentGb: round(budget * 0.33, 5),
    streamGb: Math.max(KNOBS.streamGb.min, budget - round(budget * 0.27, 5) - round(budget * 0.33, 5)),
    parts,
    keepDays: 30,
  };
}

/** a plan inside the knobs' limits (anything typed or saved goes through here) */
export function clampPlan(p: Partial<Record<Knob, unknown>>, fallback: Plan): Plan {
  const out = { ...fallback };
  for (const k of Object.keys(KNOBS) as Knob[]) {
    const v = Number(p[k]);
    if (Number.isFinite(v)) out[k] = clamp(round(v, KNOBS[k].step), KNOBS[k].min, KNOBS[k].max);
  }
  return out;
}

export interface Estimate {
  /** disk the caches use when full */
  diskGb: number;
  /** memory the whole stack may use at its peak with this plan */
  ramGb: number;
  /** titles whose opening is kept */
  openings: number;
  /** hours of 4K playback the recent cache holds */
  recentHours: number;
  /** Usenet read speed for anything not cached, MB/s */
  coldMBps: number;
  /** seconds to the picture */
  start: number;
  reopen: number;
  resume: number;
  jump: [number, number];
  /** warnings in plain words (empty when the plan fits) */
  notes: string[];
}

const sec = (x: number) => Math.round(x * 10) / 10;

export function estimate(p: Plan, m: Machine): Estimate {
  const lineMBps = m.lineMbps ? (m.lineMbps / 8) * 0.9 : Infinity;
  const usable = Math.min(p.parts, Math.max(1, Math.floor(m.connections / 2.5)));
  const coldMBps = Math.min(usable <= 1 ? ONE_READER_MBPS : usable * PART_MBPS, lineMBps);
  const cold = PIECE_MB / coldMBps;
  const diskGb = p.openingsGb + p.recentGb + p.streamGb;
  const ramGb = BASE_RAM_GB + ALTMOUNT_RAM_GB + rcloneMemGb(p.parts);
  const notes: string[] = [];
  if (diskGb > m.freeGb * 0.8) notes.push('More than the disk can spare');
  if (ramGb > m.ramGb * 0.85) notes.push('More memory than this server has to spare');
  if (p.parts * 2.5 > m.connections) notes.push(`Your Usenet plan's ${m.connections} connections can't feed ${p.parts} parts`);
  return {
    diskGb,
    ramGb: Math.round(ramGb * 10) / 10,
    openings: Math.floor(p.openingsGb / (m.pins ? PIN_TITLE_GB : HEAD_TITLE_GB)),
    recentHours: Math.floor((p.recentGb * 1000) / (BITRATE_MBPS * 3600)),
    coldMBps: Math.round(coldMBps * 10) / 10,
    start: sec(WARM.start + cold),
    reopen: sec(p.openingsGb > 0 ? WARM.start : WARM.start + cold),
    resume: sec(m.pins && p.openingsGb > 0 ? WARM.resume : WARM.resume + cold),
    jump: [sec(WARM.jump), sec(WARM.jump + cold)],
    notes,
  };
}

/** the .env lines a plan becomes (deploy/home/compose.yml and the setup tool read them) */
export function planEnv(p: Plan, m: Pick<Machine, 'pins'>): Record<string, string> {
  return {
    STORAGE_OPENINGS_GB: String(p.openingsGb),
    STORAGE_RECENT_GB: String(p.recentGb),
    STORAGE_KEEP_DAYS: String(p.keepDays),
    // pins live in AltMount's segment cache; without them the app's own opening store keeps the openings
    ALTMOUNT_SEGCACHE_GB: String(p.recentGb + (m.pins ? p.openingsGb : 0)),
    ALTMOUNT_PIN_GB: String(m.pins ? p.openingsGb : 0),
    HEADSTORE_GB: String(m.pins ? 20 : Math.max(5, p.openingsGb)),
    VFS_CACHE_MAX_GB: String(p.streamGb),
    RCLONE_STREAMS: String(p.parts),
    RCLONE_MEM_LIMIT: `${rcloneMemGb(p.parts)}g`,
  };
}

/** the plan a server runs now, from its settings (undefined: never set, the recommendation applies) */
export function planFromEnv(env: Record<string, string | undefined>): Plan | undefined {
  if (!env.STORAGE_OPENINGS_GB || !env.VFS_CACHE_MAX_GB) return undefined;
  return clampPlan(
    { openingsGb: env.STORAGE_OPENINGS_GB, recentGb: env.STORAGE_RECENT_GB, streamGb: env.VFS_CACHE_MAX_GB, parts: env.RCLONE_STREAMS, keepDays: env.STORAGE_KEEP_DAYS },
    { openingsGb: 0, recentGb: 0, streamGb: 50, parts: 8, keepDays: 30 },
  );
}

export const pinsFromEnv = (env: Record<string, string | undefined>): boolean => env.ALTMOUNT_PINS === 'on' || /evsiu/.test(`${env.ALTMOUNT_IMAGE ?? ''}:${env.ALTMOUNT_TAG ?? ''}`);
