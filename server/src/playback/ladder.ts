// A converted film in several qualities, so the player can slide down when the line dips and back up after, without stopping
// (30 Dec 2026: an iPhone away from home. The one-second test read 30 Mbps, the line then gave 2 to 9, the film went out at 7.6 in one
// quality only, and it ran dry every few seconds). Jellyfin lists one converted quality per play; this adds lower ones to that list.
//
// Jellyfin names a conversion's files after the play session, not after its bitrate: asked for a lower bitrate inside the same session it
// goes on sending the old pieces. So each quality is a session of its own ("<session>-q2"), cut at the same moments as the first.
// Only the quality being loaded is converted: the one before it is stopped as soon as a piece of another is asked for.

/** each lower quality as a share of the first one */
const STEPS = [0.65, 0.4, 0.2, 0.1];
/** a converted picture below this (bits/s) is not worth offering */
const LOWEST_BPS = 700_000;
/** the picture's size at a bitrate: fewer, cleaner pixels look better than many poor ones */
const widthAt = (bps: number): number => (bps >= 4_500_000 ? 1920 : bps >= 2_500_000 ? 1280 : bps >= 1_200_000 ? 960 : 640);

const SESSION = /([?&]PlaySessionId=)([^&]+)/i;
const VARIANT = /-q[1-9]$/;

/** the session a stream address belongs to (a lower quality: its own) */
export const sessionOf = (url: string): string | undefined => SESSION.exec(url)?.[2];

const setParam = (url: string, name: string, value: number): string => {
  const re = new RegExp(`([?&]${name}=)[^&]*`, 'i');
  return re.test(url) ? url.replace(re, `$1${value}`) : `${url}&${name}=${value}`;
};

/** Jellyfin's list of one converted picture with lower qualities after it; any other list comes back as it is.
 *  `sentMbps`: what the play really sends (convertedMbps). Without a limit from the player Jellyfin's address says 130 to 200 Mbps, far over
 *  that, and the lower qualities were shares of it: the lowest was still 20 Mbps (2 Jan 2027, a 4K episode on the live server). */
export function withLadder(master: string, sentMbps?: number): string {
  const lines = master.split(/\r?\n/);
  const at = lines.flatMap((l, i) => (l.startsWith('#EXT-X-STREAM-INF:') ? [i] : []));
  const inf = lines[at[0] ?? -1];
  const uri = lines[(at[0] ?? -2) + 1];
  const asked = Number(/[?&]VideoBitrate=(\d+)/i.exec(uri ?? '')?.[1]);
  if (at.length !== 1 || !inf || !uri || uri.startsWith('#') || !SESSION.test(uri) || !(asked > 0)) return master;
  const top = sentMbps && sentMbps > 0 ? Math.min(asked, Math.round(sentMbps * 1e6)) : asked;
  /** the sound and the wrapping around the picture */
  const rest = Math.max(1, (Number(/[:,]BANDWIDTH=(\d+)/.exec(inf)?.[1]) || asked) - asked);
  const says = (l: string, rate: number) => l.replace(/([:,])BANDWIDTH=\d+/, `$1BANDWIDTH=${rate}`).replace(/AVERAGE-BANDWIDTH=\d+/, `AVERAGE-BANDWIDTH=${rate}`);
  const [w, h] = (/RESOLUTION=(\d+)x(\d+)/.exec(inf)?.slice(1) ?? []).map(Number);
  const out: string[] = [];
  STEPS.forEach((share, i) => {
    const bps = Math.round((top * share) / 1000) * 1000;
    if (bps < LOWEST_BPS) return;
    const width = Math.min(w || 1920, widthAt(bps));
    const height = w && h ? Math.round((h * width) / w / 2) * 2 : undefined;
    let u = setParam(uri, 'VideoBitrate', bps);
    // (Jellyfin fits the picture inside both; the longer side alone would leave a tall picture larger than meant)
    u = setParam(u, 'MaxWidth', width);
    if (height) u = setParam(u, 'MaxHeight', height);
    u = u.replace(SESSION, `$1$2-q${i + 1}`);
    let l = says(inf, rest + bps);
    if (height) l = l.replace(/RESOLUTION=\d+x\d+/, `RESOLUTION=${width}x${height}`);
    out.push(l, u);
  });
  lines[at[0]!] = top < asked ? says(inf, rest + top) : inf;
  lines.splice(at[0]! + 2, 0, ...out);
  return lines.join('\n');
}

/** the head start a piece gets over its quality's opening part: Jellyfin has begun on the piece by then */
const HEAD_START_MS = 300;

interface Play { on: string; leaving: Map<string, Promise<unknown>>; asked: Set<string>; onAsked: (() => void)[] }

/** which quality each play is on, and the stop of the one it left */
export class LadderPlays {
  private plays = new Map<string, Play>();
  constructor(private stop: (token: string, session: string) => Promise<unknown>, private max = 500) {}

  /** the session being converted for this play */
  current(play: string): string {
    return this.plays.get(play)?.on ?? play;
  }

  private of(play: string): Play {
    let e = this.plays.get(play);
    if (!e) {
      this.plays.set(play, (e = { on: play, leaving: new Map(), asked: new Set([play]), onAsked: [] }));
      while (this.plays.size > this.max) this.plays.delete(this.plays.keys().next().value as string);
    }
    return e;
  }

  private mine = (play: string, session: string | undefined): session is string => !!session && (session === play || (VARIANT.test(session) && session.replace(VARIANT, '') === play));

  /**
   * A piece of `session` is about to be asked of Jellyfin. Another quality than the last one: the last one's conversion is stopped. One of the
   * same name that is still being stopped is waited for: its files go with it, and a new one must not start among them.
   */
  async piece(play: string, session: string | undefined, token: string): Promise<void> {
    if (!this.mine(play, session)) return;
    if (session === play && !this.plays.has(play)) return; // never left its first quality
    const e = this.of(play);
    if (e.on !== session) {
      const old = e.on;
      e.on = session;
      e.asked.delete(old);
      const p: Promise<unknown> = this.stop(token, old).catch(() => undefined).finally(() => void (e.leaving.get(old) === p && e.leaving.delete(old)));
      e.leaving.set(old, p);
    }
    await e.leaving.get(session);
    e.asked.add(session);
    for (const f of e.onAsked.splice(0)) f();
  }

  /**
   * The opening part of a quality nobody converts yet. The player asks for it together with the piece it wants; sent to Jellyfin first it would
   * start the conversion at 0:00, to be thrown away a moment later (4 s in the test). It waits for the piece, at most `maxMs`.
   */
  async opening(play: string, session: string | undefined, maxMs = 1500): Promise<void> {
    if (!this.mine(play, session)) return;
    if (session === play && !this.plays.has(play)) return;
    const e = this.of(play);
    const until = Date.now() + maxMs;
    if (e.asked.has(session)) return;
    while (!e.asked.has(session) && Date.now() < until) {
      await new Promise<void>((res) => {
        const t = setTimeout(res, until - Date.now());
        e.onAsked.push(() => (clearTimeout(t), res()));
      });
    }
    await new Promise((r) => setTimeout(r, HEAD_START_MS));
  }

  /** the play is over: the sessions whose conversion may still run */
  end(play: string): string[] {
    const e = this.plays.get(play);
    this.plays.delete(play);
    return e && e.on !== play ? [play, e.on] : [play];
  }
}
