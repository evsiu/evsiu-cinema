// Guide matching for the iptv-org lineup. The free XMLTV feeds (epgshare01) name their channels "CNN.HD.us2",
// "FS1.HD.us2", "truTV.HD.(Pacific).us2" while our playlist carries iptv-org ids ("CNN.us", "FS1.us"): Jellyfin
// matches on id (then exact name), so only ~70 of 1,500 channels got a guide and the rest showed filler. This builds
// ONE XMLTV file whose channel ids are our playlist ids, matched by normalised name, with only the programmes in
// the next ~2 days kept (a few MB instead of 100+ MB).
import { gunzipSync } from 'node:zlib';

export interface EpgChannelRef { id: string; name: string }

/** "Fox News Channel HD (East)" -> "foxnews"; the same name from both sides lands on the same key */
export function normName(s: string): string {
  return s
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/\b(hd|sd|uhd|fhd|hevc|us\d*|usa|east|network|channel|tv|television|the)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '');
}

const WEST = /\b(pacific|west|mountain|central)\b/i;
const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** XMLTV "20261027023000 +0000" -> epoch ms */
export function xmltvTime(s: string): number {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{4})?/.exec(s.trim());
  if (!m) return NaN;
  const base = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +(m[6] ?? 0));
  const off = m[7] ? (m[7][0] === '-' ? -1 : 1) * (+m[7].slice(1, 3) * 60 + +m[7].slice(3, 5)) * 60_000 : 0;
  return base - off;
}

export interface GuideSource { xml: string }

/** Streaming merge: feed XMLTV documents one at a time (each can be 100 MB of text) and keep only the matched part. */
/** programme artwork (<icon>, <image>): the app never shows it, and Jellyfin downloads every one into its image cache
 *  (13k files, ~10 GB a day measured on the NAS), so it is dropped from the guide we publish. */
const ARTWORK = /<(icon|image)\b[^>]*?(\/>|>[\s\S]*?<\/\1>)/g;

export class GuideMerger {
  private want = new Map<string, EpgChannelRef[]>();
  private taken = new Map<string, { id: string; west: boolean }>(); // our id -> chosen xmltv id
  private progs = new Map<string, string[]>(); // our id -> programme xml
  private seen = new Set<string>();
  private lo: number;
  private hi: number;
  constructor(private refs: EpgChannelRef[], now = Date.now(), fromMs = -3 * 3600_000, toMs = 48 * 3600_000) {
    for (const r of refs) { const k = normName(r.name); if (k) (this.want.get(k) ?? this.want.set(k, []).get(k)!).push(r); }
    this.lo = now + fromMs;
    this.hi = now + toMs;
  }
  add(xml: string): void {
    // xmltv channel id -> our refs, for the channels this feed carries (East beats West; earlier feeds win ties)
    const local = new Map<string, EpgChannelRef[]>();
    for (const m of xml.matchAll(/<channel id="([^"]*)">([\s\S]*?)<\/channel>/g)) {
      const xid = unesc(m[1]!);
      const names = [...m[2]!.matchAll(/<display-name[^>]*>([^<]*)</g)].map((x) => unesc(x[1]!));
      names.push(xid.replace(/\.[a-z]{2}\d*$/i, '').replace(/\./g, ' '));
      const west = WEST.test(xid) || names.some((n) => WEST.test(n));
      for (const n of names) {
        for (const r of this.want.get(normName(n)) ?? []) {
          const have = this.taken.get(r.id);
          if (have && have.id !== xid && !(have.west && !west)) continue;
          this.taken.set(r.id, { id: xid, west });
          const l = local.get(xid) ?? local.set(xid, []).get(xid)!;
          if (!l.includes(r)) l.push(r);
        }
      }
    }
    for (const m of xml.matchAll(/<programme\s([^>]*)>([\s\S]*?)<\/programme>/g)) {
      const attrs = m[1]!;
      const ch = /channel="([^"]*)"/.exec(attrs)?.[1];
      const targets = ch ? local.get(unesc(ch)) : undefined;
      if (!targets) continue;
      const st = xmltvTime(/start="([^"]*)"/.exec(attrs)?.[1] ?? '');
      const en = xmltvTime(/stop="([^"]*)"/.exec(attrs)?.[1] ?? '');
      if (!(st < this.hi && en > this.lo)) continue;
      for (const t of targets) {
        if (this.taken.get(t.id)?.id !== unesc(ch!)) continue; // a better feed took this channel
        const key = `${t.id}|${st}`;
        if (this.seen.has(key)) continue;
        this.seen.add(key);
        (this.progs.get(t.id) ?? this.progs.set(t.id, []).get(t.id)!).push(`<programme ${attrs.replace(/channel="[^"]*"/, `channel="${escAttr(t.id)}"`)}>${m[2]!.replace(ARTWORK, '')}</programme>`);
      }
    }
  }
  finish(): { xml: string; matched: number; programmes: number } {
    const ids = [...this.progs.keys()];
    const chans = this.refs.filter((r) => this.progs.has(r.id)).map((r) => `<channel id="${escAttr(r.id)}"><display-name>${escAttr(r.name)}</display-name></channel>`);
    const body = ids.flatMap((id) => this.progs.get(id)!);
    return { xml: `<?xml version="1.0" encoding="UTF-8"?>\n<tv generator-info-name="evsiu-cinema">\n${chans.join('\n')}\n${body.join('\n')}\n</tv>\n`, matched: chans.length, programmes: body.length };
  }
}

/** pure: merge XMLTV documents into one keyed by our channel ids. */
export function mergeGuides(sources: string[], refs: EpgChannelRef[], now = Date.now()): { xml: string; matched: number; programmes: number } {
  const g = new GuideMerger(refs, now);
  for (const x of sources) g.add(x);
  return g.finish();
}

export async function fetchGuide(url: string, f: typeof fetch = fetch): Promise<string> {
  const r = await f(url, { signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`guide ${url}: HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  return (buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf).toString('utf8');
}
