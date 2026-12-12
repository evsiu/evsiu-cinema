// Sports replays stored on the NAS (Watch replay → Sportarr → Jellyfin's Sports library): list them for Manage storage and
// the janitor, and remove one everywhere it lives. Shared rules in shared/replay-retention.ts.
// Sportarr 4.1.x routes used (read from the live NAS's Sportarr build, 12 Dec 2026):
//   GET    /api/leagues                                  leagues
//   GET    /api/leagues/{id}/files                       { files: [{ id, eventId, eventTitle, filePath, size, added, exists }] }
//   GET    /api/events/{id}/files                        [{ id, eventId, filePath, size, added, exists }]
//   DELETE /api/events/{eventId}/files/{fileId}          forget the event's file (Sportarr's own "delete file")
// Jellyfin: the Sports library items with every user's play data, and DELETE /Items/{id} (server key), which deletes the
// item and the file behind it, so the file goes even if Sportarr only forgot it.
import { sameReplayFile, type ReplayCopy } from '../../../shared/replay-retention';

export interface ReplayJellyfinFile {
  id: string;
  path: string;
  name: string;
  league: string;
  /** ms epoch Jellyfin added it */
  created: number | null;
  /** ms epoch of the latest play by any Jellyfin user */
  lastPlayed: number | null;
}

export interface ReplayJellyfin {
  /** every item of the Sports libraries that has a file (not Sportarr's placeholder for a future event) */
  sportsFiles(): Promise<ReplayJellyfinFile[]>;
  /** Jellyfin item ids someone is playing or paused on now */
  playingNow(): Promise<Set<string>>;
  deleteItem(id: string): Promise<void>;
  refreshSportsFolder(path: string): Promise<void>;
}

interface SpLeague { id: number; name?: string }
interface SpFile { id: number; eventId: number; eventTitle?: string; filePath?: string; size?: number; added?: string; exists?: boolean }

const ms = (s?: string | null) => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isFinite(t) && t > 0 ? t : null;
};

export class ReplayStore {
  private fetchImpl: typeof fetch;

  constructor(private o: { url: string; apiKey: string; jf: ReplayJellyfin; fetchImpl?: typeof fetch; lastPlayedInApp?: (itemIds: string[]) => number | null; playingInApp?: (itemIds: string[]) => boolean }) {
    this.fetchImpl = o.fetchImpl ?? fetch;
  }

  static fromEnv(env: NodeJS.ProcessEnv, deps: Omit<ConstructorParameters<typeof ReplayStore>[0], 'url' | 'apiKey'>): ReplayStore | null {
    return env.SPORTARR_URL && env.SPORTARR_API_KEY ? new ReplayStore({ ...deps, url: env.SPORTARR_URL.replace(/\/$/, ''), apiKey: env.SPORTARR_API_KEY }) : null;
  }

  private async call<T>(method: 'GET' | 'DELETE', path: string): Promise<T> {
    const r = await this.fetchImpl(`${this.o.url}${path}`, { method, headers: { 'X-Api-Key': this.o.apiKey }, signal: AbortSignal.timeout(method === 'GET' ? 15_000 : 60_000) });
    if (!r.ok && !(method === 'DELETE' && r.status === 404)) throw new Error(`Sportarr ${method} ${path.split('?')[0]}: HTTP ${r.status}`);
    const t = await r.text();
    return (t ? JSON.parse(t) : undefined) as T;
  }

  /**
   * Every replay file on the NAS: Sportarr's event files, joined to the Jellyfin items that show them, plus any file in a Sports library
   * that Sportarr doesn't know (put there by hand or left behind): nothing stored is left out. Throws when Sportarr or Jellyfin can't be
   * read, so a half list never drives a removal.
   */
  async list(): Promise<ReplayCopy[]> {
    const [leaguesRaw, jfFiles, playing] = await Promise.all([this.call<SpLeague[] | { records?: SpLeague[] }>('GET', '/api/leagues'), this.o.jf.sportsFiles(), this.o.jf.playingNow()]);
    const leagues = Array.isArray(leaguesRaw) ? leaguesRaw : leaguesRaw?.records ?? [];
    const out: ReplayCopy[] = [];
    const claimed = new Set<string>();
    for (const l of leagues) {
      const r = await this.call<{ files?: SpFile[] } | SpFile[]>('GET', `/api/leagues/${l.id}/files`);
      const files = Array.isArray(r) ? r : r?.files ?? [];
      for (const f of files) {
        if (f.exists === false || !f.filePath) continue;
        const items = jfFiles.filter((j) => sameReplayFile(j.path, f.filePath));
        for (const j of items) claimed.add(j.id);
        out.push(this.copy({ id: `sports:${l.id}:${f.eventId}:${f.id}`, leagueId: l.id, eventId: f.eventId, fileId: f.id, league: l.name ?? items[0]?.league ?? 'Sports', title: f.eventTitle ?? items[0]?.name ?? f.filePath.split('/').pop() ?? 'Replay', path: f.filePath, sizeBytes: Number(f.size) || 0, addedAt: ms(f.added) ?? minOf(items.map((j) => j.created)) }, items, playing));
      }
    }
    for (const j of jfFiles) {
      if (claimed.has(j.id)) continue;
      out.push(this.copy({ id: `sports:jf:${j.id}`, league: j.league, title: j.name, path: j.path, sizeBytes: 0, addedAt: j.created }, [j], playing));
    }
    return out;
  }

  private copy(base: Omit<ReplayCopy, 'itemIds' | 'lastPlayedAt' | 'playingNow'>, items: ReplayJellyfinFile[], playing: Set<string>): ReplayCopy {
    const itemIds = items.map((j) => j.id);
    const last = Math.max(0, ...items.map((j) => j.lastPlayed ?? 0), this.o.lastPlayedInApp?.(itemIds) ?? 0);
    return { ...base, itemIds, lastPlayedAt: last || null, playingNow: itemIds.some((id) => playing.has(id)) || !!this.o.playingInApp?.(itemIds) };
  }

  /** the copy with this Manage storage id, read fresh */
  async find(id: string): Promise<ReplayCopy | undefined> {
    return (await this.list()).find((c) => c.id === id);
  }

  /**
   * Remove one replay everywhere it lives: Sportarr forgets the event file, Jellyfin deletes the item and the file behind it, the league's
   * show is refreshed. Then Sportarr is read again: a file it still lists as present is an error (nothing is reported removed that isn't).
   * The event itself stays in Sportarr (unmonitored), so Watch replay can fetch the game again.
   */
  async remove(c: ReplayCopy): Promise<{ sportarr: boolean; jellyfinItems: string[] }> {
    let sportarr = false;
    if (c.eventId !== undefined && c.fileId !== undefined) {
      await this.call('DELETE', `/api/events/${c.eventId}/files/${c.fileId}`);
      sportarr = true;
    }
    const jellyfinItems: string[] = [];
    for (const id of c.itemIds) {
      try {
        await this.o.jf.deleteItem(id);
        jellyfinItems.push(id);
      } catch (e) {
        const status = (e as { response?: { status?: number }; status?: number }).response?.status ?? (e as { status?: number }).status;
        if (status !== 404) throw e;
      }
    }
    await this.o.jf.refreshSportsFolder(c.path).catch(() => undefined);
    if (c.eventId !== undefined) {
      const left = await this.call<SpFile[] | { files?: SpFile[] }>('GET', `/api/events/${c.eventId}/files`).catch(() => null);
      const files = Array.isArray(left) ? left : left?.files ?? [];
      if (files.some((f) => f.id === c.fileId && f.exists !== false)) throw new Error(`Sportarr still lists ${c.title}`);
    }
    return { sportarr, jellyfinItems };
  }
}

function minOf(xs: (number | null)[]): number | null {
  const v = xs.filter((x): x is number => typeof x === 'number' && x > 0);
  return v.length ? Math.min(...v) : null;
}

