// The search spelling dictionary: every word of the popular titles and people TMDB lists, weighted by popularity.
// Filled once a day from TMDB's public daily ID exports (files.tmdb.org, no key, ~10 MB gzipped each), saved in the cache dir so a
// restart answers at once, and topped up with every title the BFF sees (library, search pools). Words only: about 2 MB.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import { SpellDict } from '../../../shared/search/spell';

type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; body: unknown }>;

/** how many titles / people of each export count (most popular first): the long tail is mostly junk uploads that teach misspellings */
const KEEP = { movie: 120_000, tv: 60_000, person: 60_000 } as const;
const EXPORTS = [
  { kind: 'movie', file: 'movie_ids', field: 'original_title' },
  { kind: 'tv', file: 'tv_series_ids', field: 'original_name' },
  { kind: 'person', file: 'person_ids', field: 'name' },
] as const;
const DAY = 86_400_000;

const stamp = (d: Date) => `${String(d.getUTCMonth() + 1).padStart(2, '0')}_${String(d.getUTCDate()).padStart(2, '0')}_${d.getUTCFullYear()}`;

/** the `keep` most popular names of one export (a JSON object per line), read as a stream */
export async function readExport(lines: AsyncIterable<string>, field: string, keep: number): Promise<[string, number][]> {
  const out: [string, number][] = [];
  let floor = 0;
  for await (const line of lines) {
    if (!line) continue;
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (o.adult === true || o.video === true) continue;
    const name = o[field];
    const pop = Number(o.popularity);
    if (typeof name !== 'string' || !name || !Number.isFinite(pop) || pop < floor) continue;
    out.push([name, pop]);
    // bounded memory: past twice the keep, drop the less popular half
    if (out.length >= keep * 2) {
      out.sort((a, b) => b[1] - a[1]);
      out.length = keep;
      floor = out[keep - 1]![1];
    }
  }
  out.sort((a, b) => b[1] - a[1]);
  if (out.length > keep) out.length = keep;
  return out;
}

export class Spelling {
  readonly dict = new SpellDict();
  private loaded: Promise<void> | null = null;
  private refreshing: Promise<void> | null = null;
  private at = 0;

  constructor(private file: string, private fetchImpl: FetchLike | null, private now: () => number = Date.now, private log: (m: string, d?: unknown) => void = () => undefined) {}

  /** the saved dictionary (once) */
  ready(): Promise<void> {
    return (this.loaded ??= readFile(this.file, 'utf8')
      .then((t) => {
        const j = JSON.parse(t) as { at?: number; words?: [string, number][]; phrases?: [string, string, number][] };
        this.dict.load(j.words ?? []);
        this.dict.loadPhrases(j.phrases ?? []);
        // a file saved before short titles were kept ("walle" -> "wall e") is read again from TMDB on the next refresh
        this.at = j.phrases ? (j.at ?? 0) : 0;
        this.dict.warm();
      })
      .catch(() => undefined));
  }

  /** titles already taught (each counts once, however often a list or the library shows it again) */
  private taught = new Set<string>();

  learn(title: string | undefined, popularity?: number): void {
    if (!title || this.taught.has(title)) return;
    if (this.taught.size > 200_000) this.taught.clear();
    this.taught.add(title);
    this.dict.add(title, popularity ?? 1);
  }

  /** read TMDB's daily lists when the saved ones are a day old (never blocks a search; one at a time) */
  refresh(force = false): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.ready()
      .then(async () => {
        if (!this.fetchImpl || (!force && this.now() - this.at < DAY)) return;
        const fresh = new SpellDict();
        let got = 0;
        for (const e of EXPORTS) {
          const rows = await this.download(e.file, e.field, KEEP[e.kind]).catch((err) => (this.log('spelling export failed', { file: e.file, err: String(err) }), null));
          if (!rows) continue;
          for (const [n, p] of rows) fresh.add(n, p);
          got++;
        }
        if (!got) return;
        this.dict.load(fresh.entries());
        this.dict.loadPhrases(fresh.phrases());
        this.dict.warm();
        this.at = this.now();
        await this.save();
        this.log('spelling dictionary refreshed', { words: this.dict.size, lists: got });
      })
      .finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  private async download(file: string, field: string, keep: number): Promise<[string, number][] | null> {
    // the export for a day appears around 08:00 UTC: yesterday's is always there, the day before as a fallback
    for (const back of [1, 2]) {
      const url = `https://files.tmdb.org/p/exports/${file}_${stamp(new Date(this.now() - back * DAY))}.json.gz`;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 120_000);
      timer.unref?.();
      try {
        const r = await this.fetchImpl!(url, { signal: ctl.signal });
        if (!r.ok || !r.body) continue;
        const src = Readable.fromWeb(r.body as Parameters<typeof Readable.fromWeb>[0]).pipe(createGunzip());
        return await readExport(createInterface({ input: src, crlfDelay: Infinity }), field, keep);
      } finally {
        clearTimeout(timer);
      }
    }
    return null;
  }

  private async save(): Promise<void> {
    const body = JSON.stringify({ version: 1, at: this.at, words: this.dict.entries().map(([w, n]) => [w, Math.round(n * 100) / 100]), phrases: this.dict.phrases().map(([k, w, n]) => [k, w, Math.round(n * 100) / 100]) });
    await mkdir(dirname(this.file), { recursive: true });
    await writeFile(`${this.file}.tmp`, body);
    await rename(`${this.file}.tmp`, this.file);
  }
}
