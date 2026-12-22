// HLS playlist crawling for offline copies (pure; unit tested in tests/unit/downloads-hls.test.ts).
// A playlist's URIs (segment lines, URI="…" attributes of #EXT-X-MAP / #EXT-X-MEDIA / #EXT-X-KEY, variant lines) are
// resolved against the playlist's own address and replaced with flat local names (r0.m3u8, r1.ts, …), so a downloaded copy
// is a folder of files the service worker can serve from /_dl/<id>/.

export interface Ref {
  /** absolute URL on the server */
  url: string;
  /** local file name, e.g. "r3.m4s" */
  name: string;
  playlist: boolean;
}

const URI_ATTR = /URI="([^"]+)"/g;

const extOf = (u: string): string => {
  const m = /\.([a-z0-9]{1,5})(?:$|\?)/i.exec(u.split('#')[0]);
  return m ? m[1].toLowerCase() : 'bin';
};

const isPlaylistUrl = (u: string): boolean => /\.m3u8(?:$|\?)/i.test(u) || /\/(master|main)\.m3u8/i.test(u);

/** Rewrites one playlist. `alloc(url)` returns the (stable) local name for a URL; unseen URLs become new refs. */
export function rewritePlaylist(text: string, baseUrl: string, alloc: (abs: string, playlist: boolean) => string): string {
  const abs = (u: string) => new URL(u, baseUrl).toString();
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let nextIsVariant = false;
  for (const line of lines) {
    if (!line.trim()) {
      out.push(line);
      continue;
    }
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-STREAM-INF') || line.startsWith('#EXT-X-I-FRAME-STREAM-INF')) nextIsVariant = line.startsWith('#EXT-X-STREAM-INF');
      out.push(
        line.replace(URI_ATTR, (_m, u: string) => {
          // KEY with METHOD=NONE has no URI; data: URIs stay as they are
          if (/^data:/i.test(u)) return `URI="${u}"`;
          const a = abs(u);
          return `URI="${alloc(a, isPlaylistUrl(a) || line.startsWith('#EXT-X-MEDIA') || line.startsWith('#EXT-X-I-FRAME'))}"`;
        }),
      );
      continue;
    }
    const a = abs(line.trim());
    out.push(alloc(a, nextIsVariant || isPlaylistUrl(a)));
    nextIsVariant = false;
  }
  return out.join('\n');
}

/** A name allocator shared by every playlist of one download. */
export function nameAllocator(): { alloc: (abs: string, playlist: boolean) => string; refs: Ref[] } {
  const byUrl = new Map<string, Ref>();
  const refs: Ref[] = [];
  const alloc = (url: string, playlist: boolean): string => {
    const hit = byUrl.get(url);
    if (hit) return hit.name;
    const name = `r${refs.length}.${playlist ? 'm3u8' : extOf(url)}`;
    const ref: Ref = { url, name, playlist };
    byUrl.set(url, ref);
    refs.push(ref);
    return name;
  };
  return { alloc, refs };
}

/** For a master playlist: keep only the first variant (a download session is capped to one rendition already; this guards against ladders). */
export function firstVariantOnly(master: string): string {
  const lines = master.split(/\r?\n/);
  const out: string[] = [];
  let seen = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('#EXT-X-STREAM-INF')) {
      if (seen) {
        i++; // drop the URI line too
        continue;
      }
      seen = true;
    }
    out.push(l);
  }
  return out.join('\n');
}

/** The first variant's own playlist, when that is the whole film: a master with separate sound renditions needs its master. */
export function firstVariantUrl(master: string, baseUrl: string): string | null {
  if (/^#EXT-X-MEDIA:.*URI="/m.test(master)) return null;
  const lines = master.split(/\r?\n/);
  const i = lines.findIndex((l) => l.startsWith('#EXT-X-STREAM-INF'));
  const uri = i < 0 ? undefined : lines.slice(i + 1).find((l) => l.trim() && !l.startsWith('#'));
  return uri ? new URL(uri.trim(), baseUrl).toString() : null;
}

export const contentTypeFor = (name: string): string => {
  const e = name.split('.').pop() ?? '';
  return (
    { m3u8: 'application/vnd.apple.mpegurl', ts: 'video/mp2t', m4s: 'video/iso.segment', mp4: 'video/mp4', aac: 'audio/aac', vtt: 'text/vtt', webvtt: 'text/vtt', json: 'application/json' } as Record<string, string>
  )[e] ?? 'application/octet-stream';
};
