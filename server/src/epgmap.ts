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

/** pure: merge XMLTV documents into one keyed by our channel ids. Returns the file and how many channels matched. */
export function mergeGuides(sources: string[], refs: EpgChannelRef[], now = Date.now(), fromMs = -3 * 3600_000, toMs = 48 * 3600_000): { xml: string; matched: number; programmes: number } {
  const want = new Map<string, EpgChannelRef[]>();
  for (const r of refs) { const k = normName(r.name); if (k) (want.get(k) ?? want.set(k, []).get(k)!).push(r); }
  // xmltv channel id -> our refs (a channel may exist in several feeds: first source wins; East beats West)
  const map = new Map<string, EpgChannelRef[]>();
  const taken = new Map<string, { id: string; west: boolean }>(); // our id -> chosen xmltv id
  for (const xml of sources) {
    for (const m of xml.matchAll(/<channel id="([^"]*)">([\s\S]*?)<\/channel>/g)) {
      const xid = unesc(m[1]!);
      const names = [...m[2]!.matchAll(/<display-name[^>]*>([^<]*)</g)].map((x) => unesc(x[1]!));
      names.push(xid.replace(/\.us\d*$/i, '').replace(/\./g, ' '));
      const west = WEST.test(xid) || names.some((n) => WEST.test(n));
      for (const n of names) {
        for (const r of want.get(normName(n)) ?? []) {
          const have = taken.get(r.id);
          if (have && (have.id === xid || !(have.west && !west))) continue;
          taken.set(r.id, { id: xid, west });
        }
      }
    }
  }
  for (const [ourId, t] of taken) { const r = refs.find((x) => x.id === ourId)!; (map.get(t.id) ?? map.set(t.id, []).get(t.id)!).push(r); }
  const lo = now + fromMs, hi = now + toMs;
  const progs: string[] = [];
  const seen = new Set<string>();
  for (const xml of sources) {
    for (const m of xml.matchAll(/<programme\s([^>]*)>([\s\S]*?)<\/programme>/g)) {
      const attrs = m[1]!;
      const ch = /channel="([^"]*)"/.exec(attrs)?.[1];
      const targets = ch ? map.get(unesc(ch)) : undefined;
      if (!targets) continue;
      const st = xmltvTime(/start="([^"]*)"/.exec(attrs)?.[1] ?? '');
      const en = xmltvTime(/stop="([^"]*)"/.exec(attrs)?.[1] ?? '');
      if (!(st < hi && en > lo)) continue;
      for (const t of targets) {
        const key = `${t.id}|${st}`;
        if (seen.has(key)) continue; // a second feed carrying the same channel
        seen.add(key);
        progs.push(`<programme ${attrs.replace(/channel="[^"]*"/, `channel="${escAttr(t.id)}"`)}>${m[2]}</programme>`);
      }
    }
  }
  const chans = refs.filter((r) => taken.has(r.id)).map((r) => `<channel id="${escAttr(r.id)}"><display-name>${escAttr(r.name)}</display-name></channel>`);
  return { xml: `<?xml version="1.0" encoding="UTF-8"?>\n<tv generator-info-name="evsiu-cinema">\n${chans.join('\n')}\n${progs.join('\n')}\n</tv>\n`, matched: chans.length, programmes: progs.length };
}

export async function fetchGuide(url: string, f: typeof fetch = fetch): Promise<string> {
  const r = await f(url, { signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`guide ${url}: HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  return (buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf).toString('utf8');
}
