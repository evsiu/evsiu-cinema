export interface BenchOptions { base: string; concurrency: number; gapMs: number; windowS: number; maxMb: number; timeoutS: number; firstLevel: 'best' | 'lowest'; ids: string[]; names: string[]; all: boolean; limit: number; sample: number; session?: string; profile?: string; pin?: string; out?: string; help?: boolean }
export interface BenchRow { id: string; name: string; number?: string; tPlayMs?: number; tPlaylistMs?: number; tVariantMs?: number; tFirstSegMs?: number; ttfbSegMs?: number; ttfsMs?: number; bps?: number; bytesWindow?: number; windowS?: number; totalMs?: number; rendition?: string; renditions?: number; stream?: string; path?: string; firstSegBytes?: number; failure?: string }
export function parseArgs(argv: string[]): BenchOptions;
export function percentile(xs: number[], p: number): number | null;
export function sampleOf<T>(xs: T[], n: number, seed?: number): T[];
export function selectChannels<T extends { id: string; name: string }>(channels: T[], o: Pick<BenchOptions, 'ids' | 'names' | 'all' | 'limit' | 'sample'>): T[];
export function parseMaster(text: string, base: string): { url: string; bw: number; res: string; hevc: boolean }[];
export function pickRendition<T extends { bw: number; hevc: boolean }>(vs: T[], which?: 'best' | 'lowest'): T | undefined;
export function parseMedia(text: string, base: string): { segs: { url: string; dur: number }[]; td: number; ended: boolean };
export function startIndex(segs: { dur: number }[], td: number, syncCount?: number): number;
export function upstreamOfRelayUrl(u: string): string | undefined;
export function hostOf(u: string): string;
export function classifyFailure(stage: string, status: number, message?: string): string;
export function summarize(rows: BenchRow[]): { channels: number; ok: number; failed: number; tPlayMs: Stat; tPlaylistMs: Stat; tFirstSegMs: Stat; ttfsMs: Stat; bytesPerSec: { p50: number | null; p10: number | null }; reasons: Record<string, number> };
export interface Stat { p50: number | null; p90: number | null; max: number | null }
export function slowest(rows: BenchRow[], n?: number): BenchRow[];
export function formatRow(r: BenchRow): string;
export const HEADER: string;
export function formatReport(rows: BenchRow[], opts?: { windowS?: number }): string;
export function runPool<T, R>(items: T[], worker: (x: T, i: number) => Promise<R>, o?: { concurrency?: number; gapMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number; stop?: () => boolean }): Promise<R[]>;
export function benchChannel(ch: { id: string; name: string; number?: string }, cfg: BenchOptions, http: unknown): Promise<BenchRow>;
export function main(argv: string[]): Promise<number>;
