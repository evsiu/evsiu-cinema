// Sports recording rules, run by the server (Sports v2 › Recording; the rules themselves: shared/sports-autorec.ts). Every 30 minutes, and
// soon after the rules change: read the boards of the leagues involved (yesterday to two days ahead), the guide (48 h) and the DVR, schedule
// each wanted game's airing, and delete the rules' own recordings whose days are up. It acts as the server, not as a person: the Jellyfin
// API key on behalf of the first administrator (Catalog.auditSession), so nobody needs the app open. Without an API key it does nothing and
// the page says so.
// Safe by construction: a DVR that cannot be read stops the run before anything is deleted; only recordings in the rules' ledger are ever
// deleted (never one made by hand, one being recorded, or one someone is playing); every schedule and delete is audited.
import { AUTOREC_DEFAULT, autoRecDue, autoRecUpcoming, cleanAutoRecRules, madeFrom, missingView, planAutoRec, pruneMade, type AutoRecBoard, type AutoRecMade, type AutoRecMissing, type AutoRecRules, type AutoRecStatus } from '../../../shared/sports-autorec';
import type { SportGame } from '../../../shared/sports';
import type { LiveChannel, RecordingsData } from '../../../shared/types';

export interface AutoRecSession {
  token: string;
  userId: string;
  isKids?: boolean;
}

export interface AutoRecStore {
  rules(): AutoRecRules;
  setRules(r: AutoRecRules): void;
  made(): AutoRecMade[];
  setMade(m: AutoRecMade[]): void;
}

/** the rules and the ledger in the state database's key-value table (namespace "sports-autorec") */
export function autoRecStore(kv: { kvAll(ns: string): { key: string; value: string }[]; kvPut(ns: string, key: string, value: string): void }): AutoRecStore {
  const NS = 'sports-autorec';
  const read = <T>(key: string, fallback: T): T => {
    try {
      const v = kv.kvAll(NS).find((r) => r.key === key)?.value;
      return v ? (JSON.parse(v) as T) : fallback;
    } catch {
      return fallback;
    }
  };
  return {
    rules: () => cleanAutoRecRules(read<unknown>('rules', AUTOREC_DEFAULT)),
    setRules: (r) => kv.kvPut(NS, 'rules', JSON.stringify(r)),
    made: () => read<AutoRecMade[]>('made', []).filter((m) => m && typeof m.programId === 'string' && typeof m.gameId === 'string'),
    setMade: (m) => kv.kvPut(NS, 'made', JSON.stringify(m)),
  };
}

export interface AutoRecDeps {
  store: AutoRecStore;
  /** the server's own session (API key + first administrator), or undefined when it has none */
  session(): Promise<AutoRecSession | undefined>;
  live: {
    guide(s: AutoRecSession, hours: number): Promise<LiveChannel[]>;
    record(s: AutoRecSession, programId: string): Promise<unknown>;
    recordings(s: AutoRecSession): Promise<RecordingsData>;
    deleteRecording(s: AutoRecSession, recordingId: string): Promise<void>;
  };
  scoreboard(league: string, date: string): Promise<{ games: SportGame[] }>;
  /** Jellyfin item ids someone is playing now (a recording being watched is never deleted) */
  playingNow?(): Promise<Set<string>>;
  audit(action: string, target: string, ok: boolean, detail?: Record<string, unknown>): void;
  log?(msg: string): void;
  now?(): number;
}

const NO_KEY = 'Recording rules need the server’s Jellyfin API key (JELLYFIN_API_KEY) and an administrator account in Jellyfin.';

export class AutoRecorder {
  private running?: Promise<void>;
  private lastRun?: number;
  private lastError?: string;
  private missing: AutoRecMissing[] = [];
  private timers: ReturnType<typeof setTimeout>[] = [];
  private queued?: Promise<void>;

  constructor(private d: AutoRecDeps) {}

  private now(): number {
    return (this.d.now ?? Date.now)();
  }

  rules(): AutoRecRules {
    return this.d.store.rules();
  }

  /** new rules from the page, stored (the route then runs a fresh pass, so the page shows what they scheduled) */
  setRules(x: unknown): AutoRecRules {
    const r = cleanAutoRecRules(x);
    this.d.store.setRules(r);
    return r;
  }

  async status(): Promise<AutoRecStatus> {
    const rules = this.d.store.rules();
    const s = await this.d.session().catch(() => undefined);
    const dvr = s ? await this.d.live.recordings(s).catch(() => undefined) : undefined;
    return {
      rules,
      available: !!s,
      ...(!s ? { note: NO_KEY } : this.lastError ? { note: this.lastError } : {}),
      upcoming: autoRecUpcoming(this.d.store.made(), dvr, this.now()),
      missing: missingView(this.missing),
      ...(this.lastRun ? { lastRun: this.lastRun } : {}),
    };
  }

  /** one pass; a pass already under way is joined, not doubled. `fresh` (the rules just changed): a pass that started before reads the old
   *  rules, so one more follows it, and it only schedules: a shorter "keep" takes effect at the next timed pass (up to 30 min later), so
   *  a mis-tap on "3 days" deletes nothing before it can be undone */
  run(fresh = false): Promise<void> {
    if (this.running) {
      if (!fresh) return this.running;
      this.queued ??= this.running.then(() => {
        this.queued = undefined;
        return this.run(true);
      });
      return this.queued;
    }
    this.running = this.pass(!fresh).finally(() => (this.running = undefined));
    return this.running;
  }

  private async pass(retention: boolean): Promise<void> {
    const s = await this.d.session().catch(() => undefined);
    if (!s) {
      this.lastError = undefined;
      return;
    }
    const now = this.now();
    const rules = this.d.store.rules();
    try {
      // the DVR first: a list that can't be read stops the pass (nothing scheduled twice, nothing deleted blind)
      const dvr = await this.d.live.recordings(s);
      const made = this.d.store.made();
      const leagues = [...new Set([...rules.teams.map((t) => t.league), ...rules.playoffs])];
      let added = 0;
      if (leagues.length) {
        // the feed's day is US Eastern (espn.ts): from yesterday (a late game still on) to two days ahead
        const d0 = Date.parse(new Date(now - 5 * 3600_000).toISOString().slice(0, 10));
        const dates = [-1, 0, 1, 2].map((k) => new Date(d0 + k * 86_400_000).toISOString().slice(0, 10));
        const boards: AutoRecBoard[] = (await Promise.all(leagues.flatMap((league) => dates.map((date) => this.d.scoreboard(league, date).then((b): AutoRecBoard | undefined => ({ league, games: b.games }), () => undefined))))).filter((b): b is AutoRecBoard => !!b);
        const guide = await this.d.live.guide(s, 48);
        const plan = planAutoRec(rules, boards, guide, dvr, made, now);
        for (const a of plan.add) {
          const m = madeFrom(a, now);
          try {
            await this.d.live.record(s, a.programId);
            made.push(m);
            added++;
            // the ledger at once: a pass cut short must not leave a scheduled game unremembered (it would never be let go)
            this.d.store.setMade(made);
            this.d.audit('sports.autorec.record', m.title, true, { league: a.league, game: a.game.id, why: a.why, channel: a.channelName, start: a.start });
          } catch (e) {
            this.d.audit('sports.autorec.record', m.title, false, { league: a.league, game: a.game.id, error: (e as Error).message.slice(0, 200) });
          }
        }
        this.missing = plan.missing;
      } else this.missing = [];
      // the rules' own recordings whose days are up
      let removed = 0;
      if (retention && rules.keepDays > 0 && made.length) {
        const playing = this.d.playingNow ? await this.d.playingNow().catch(() => undefined) : new Set<string>();
        // who is playing what could not be read: delete nothing this time
        if (playing) {
          for (const { rec, made: m } of autoRecDue(rules, dvr.recordings, made, now, playing)) {
            try {
              await this.d.live.deleteRecording(s, rec.id);
              removed++;
              this.d.audit('sports.autorec.delete', m.title, true, { recording: rec.id, ended: rec.end, keepDays: rules.keepDays });
            } catch (e) {
              this.d.audit('sports.autorec.delete', m.title, false, { recording: rec.id, error: (e as Error).message.slice(0, 200) });
            }
          }
        }
      }
      this.d.store.setMade(pruneMade(made, now));
      this.lastRun = now;
      this.lastError = undefined;
      if (added || removed) this.d.log?.(`sports recording rules: ${added} scheduled, ${removed} deleted`);
    } catch (e) {
      this.lastError = `The last check of the recording rules failed: ${(e as Error).message.slice(0, 160)}`;
      this.d.log?.(`sports recording rules: ${(e as Error).message}`);
    }
  }

  /** every 30 minutes, the first two minutes after start */
  start(everyMs = 30 * 60_000, firstMs = 2 * 60_000): void {
    const first = setTimeout(() => void this.run(), firstMs);
    const every = setInterval(() => void this.run(), everyMs);
    first.unref?.();
    every.unref?.();
    this.timers.push(first, every as unknown as ReturnType<typeof setTimeout>);
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t), clearInterval(t as unknown as ReturnType<typeof setInterval>);
    this.timers = [];
  }
}
