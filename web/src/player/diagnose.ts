// "Can't play this right now" used to say only "Lost the connection to the NAS", whatever had actually gone wrong: a <video> error
// can't tell a refused stream (403 through the Cloudflare tunnel, 401 expired link) from a file the device can't decode.
// After the player gives up, this asks the stream URL itself once and turns the answer into one plain sentence.

type FetchLike = (url: string, init?: RequestInit) => Promise<Pick<Response, 'status' | 'ok' | 'text'>>;

/** One sentence for an HTTP status on the stream URL (null = the NAS answered fine, so the device is the problem). */
export function hintForStatus(status: number): string | null {
  if (status === 403) return 'The server refused the video: this device reached it through Cloudflare, and video is blocked there. Use home Wi-Fi with this phone’s DNS set to your server, or turn Tailscale on.';
  if (status === 401) return 'The stream link expired. Press Try again.';
  if (status === 404 || status === 410) return 'The server no longer has this file ready (Jellyfin restarted or the title was offloaded). Press Try again.';
  if (status === 429) return 'The profile’s stream limit is reached. Stop another screen first.';
  if (status >= 500) return 'The server answered, but Jellyfin could not produce the video (transcoder or file read failed). Its log has the reason.';
  if (status >= 400) return `The server refused the video (HTTP ${status}).`;
  return null;
}

const DEVICE_HINT = 'The server is sending the video fine, but this device could not play it (format not supported here). Try a different version or lower quality.';
const UNREACHABLE_HINT = 'This device could not reach the server at that address at all. Check Wi-Fi, DNS or Tailscale.';

/** Ask the stream URL (and, for HLS, the first media segment) and say what went wrong. Never throws. */
export async function diagnoseStream(url: string, protocol: 'hls' | 'direct', f: FetchLike = fetch as unknown as FetchLike, timeoutMs = 6000): Promise<string | null> {
  const get = async (u: string, range: boolean) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      return await f(u, { headers: range ? { Range: 'bytes=0-1' } : {}, cache: 'no-store', signal: ctl.signal });
    } finally {
      clearTimeout(t);
    }
  };
  try {
    let target = url;
    if (protocol === 'hls') {
      // master playlist → media playlist → first segment: the first answer that is not 2xx is the reason
      for (let depth = 0; depth < 3; depth++) {
        const r = await get(target, false);
        const bad = hintForStatus(r.status);
        if (bad) return bad;
        const lines = (await r.text()).split(/\r?\n/).map((l) => l.trim());
        const next = lines.find((l) => l && !l.startsWith('#'));
        if (!next) return 'The server sent an empty playlist: Jellyfin’s transcoder produced nothing. Its log has the reason.';
        const origin = typeof location !== 'undefined' ? location.href : 'http://localhost/';
        target = new URL(next, new URL(target, origin)).href;
        if (!/\.m3u8(\?|$)/i.test(next)) break;
      }
    }
    const r = await get(target, true);
    return hintForStatus(r.status) ?? DEVICE_HINT;
  } catch {
    return UNREACHABLE_HINT;
  }
}
