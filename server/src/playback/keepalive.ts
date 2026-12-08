/**
 * Keeps Jellyfin's HLS transcode jobs alive while their play is on screen.
 *
 * Jellyfin kills an HLS job (ffmpeg) when it has had no segment request and no ping for 60 s. A player whose buffer is full
 * (the Fire TV app holds up to 150 s), a pause, or a player that stops reporting while it buffers all go quiet that long. The
 * next segment request then starts a NEW job, which re-opens and re-probes the file over the mount (the "lag") and restarts
 * on a keyframe (seconds of picture again). So the BFF pings every tracked play itself, every 30 s, whatever the client does,
 * until the play stops or has shown no sign of life (segment, report) for `idleMs`.
 */
export interface KeepAliveOptions {
  everyMs?: number;
  idleMs?: number;
  now?: () => number;
}

interface Entry {
  token: string;
  seen: number;
}

export class TranscodeKeepAlive {
  private readonly plays = new Map<string, Entry>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly everyMs: number;
  private readonly idleMs: number;
  private readonly now: () => number;

  constructor(
    private readonly ping: (token: string, playSessionId: string) => Promise<void>,
    o: KeepAliveOptions = {},
  ) {
    this.everyMs = o.everyMs ?? 30_000;
    this.idleMs = o.idleMs ?? 10 * 60_000;
    this.now = o.now ?? Date.now;
  }

  /** a Jellyfin transcode play started (its PlaySessionId and the token Jellyfin knows it by) */
  track(playSessionId: string, token: string): void {
    if (this.plays.size > 500) this.sweep();
    this.plays.set(playSessionId, { token, seen: this.now() });
    this.start();
  }

  /** the play showed a sign of life: a segment request or a report */
  touch(playSessionId: string): void {
    const e = this.plays.get(playSessionId);
    if (e) e.seen = this.now();
  }

  drop(playSessionId: string): void {
    this.plays.delete(playSessionId);
    if (!this.plays.size) this.stop();
  }

  has(playSessionId: string): boolean {
    return this.plays.has(playSessionId);
  }

  get size(): number {
    return this.plays.size;
  }

  /** one round: ping every live play, forget the ones gone quiet */
  async tick(): Promise<void> {
    this.sweep();
    await Promise.all([...this.plays].map(([id, e]) => this.ping(e.token, id).catch(() => undefined)));
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.everyMs);
    this.timer.unref?.();
  }

  private sweep() {
    const t = this.now();
    for (const [id, e] of this.plays) if (t - e.seen > this.idleMs) this.plays.delete(id);
    if (!this.plays.size) this.stop();
  }
}
