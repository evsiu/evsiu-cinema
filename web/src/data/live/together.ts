// Watch Together over Jellyfin SyncPlay (live mode). One shared session object per LiveSource (audit fix: every
// watchTogether() call used to build a new object with current = null, so group updates never reached the UI).
//
// Protocol (Jellyfin SyncPlay, @jellyfin/sdk SyncPlayApi — the BFF calls it for us):
//   - group lifecycle: POST /SyncPlay/New (10.9+: answers the GroupInfoDto; older servers 204 → the BFF re-reads
//     /SyncPlay/List), /Join, /Leave; the queue with /SetNewQueue
//   - playback requests: /Pause, /Unpause, /Seek — the server answers every member (us too) with a SyncPlayCommand
//   - readiness: after a seek, a join or a stall the group waits until every member reports POST /SyncPlay/Ready;
//     a member that stalls reports POST /SyncPlay/Buffering. Both carry When, PositionTicks, IsPlaying and the
//     PlaylistItemId from the last PlayQueue update / command.
//   - updates arrive on the user's Jellyfin WebSocket, relayed by the BFF as SSE: SyncPlayGroupUpdate
//     { GroupId, Type: GroupJoined | UserJoined | UserLeft | GroupLeft | NotInGroup | StateUpdate | PlayQueue | …, Data }
//     and SyncPlayCommand { GroupId, PlaylistItemId, When, PositionTicks, Command: Pause | Unpause | Seek | Stop }.
import { API } from '../../../../shared/api';
import type { TogetherEvent, WatchGroup, WatchTogether } from '../../../../shared/types';

type Call = <T>(path: string, init?: RequestInit) => Promise<T>;
export interface EventSourceLike {
  addEventListener(type: string, fn: (m: { data?: string }) => void): void;
  close(): void;
}

/** SSE reconnect back-off (token request or stream failed) */
export const TOGETHER_RETRY_MS = [1000, 2000, 5000, 10_000, 30_000];
/** our own command coming back from the server within this window is an echo (no "X paused" toast) */
const ECHO_MS = 3000;

interface GroupInfo {
  GroupId?: string;
  GroupName?: string;
  State?: string;
  Participants?: string[];
}

const groupFrom = (g: GroupInfo, fallback?: WatchGroup | null): WatchGroup => ({
  id: g.GroupId ?? fallback?.id ?? '',
  name: g.GroupName ?? fallback?.name ?? 'Watch together',
  participants: g.Participants ?? fallback?.participants ?? [],
  state: (g.State as WatchGroup['state']) ?? fallback?.state ?? 'Idle',
});

export class LiveTogether implements WatchTogether {
  private group: WatchGroup | null = null;
  private playlistItemId: string | undefined;
  private listeners = new Set<(e: TogetherEvent) => void>();
  private es: EventSourceLike | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;
  private sent = new Map<'pause' | 'unpause' | 'seek', number>();

  constructor(
    private call: Call,
    private openEvents: (token: string) => EventSourceLike,
    private now: () => number = Date.now,
  ) {}

  current(): WatchGroup | null {
    return this.group;
  }

  private emit(e: TogetherEvent) {
    for (const l of [...this.listeners]) l(e);
  }
  private setGroup(g: WatchGroup | null, extra: Partial<TogetherEvent> = {}) {
    this.group = g;
    this.emit({ type: 'group', group: g, ...extra });
  }

  list(): Promise<WatchGroup[]> {
    return this.call<WatchGroup[]>(API.together);
  }

  async create(name: string): Promise<WatchGroup> {
    // the BFF resolves Jellyfin's 204 (pre-10.9) by re-reading the group list; an empty id still means "not found"
    const g = await this.call<WatchGroup | undefined>(API.together, { method: 'POST', body: JSON.stringify({ name }) });
    let made = g && g.id ? g : null;
    if (!made) made = (await this.list()).filter((x) => x.name === name).pop() ?? null;
    if (!made) throw new Error('The watch party was created but Jellyfin doesn’t list it yet — try again');
    this.setGroup(made);
    return made;
  }

  async join(id: string): Promise<WatchGroup> {
    await this.call(API.togetherJoin(id), { method: 'POST' });
    const g = (await this.list()).find((x) => x.id === id) ?? { id, name: 'Watch together', participants: [], state: 'Idle' as const };
    this.setGroup(g);
    return g;
  }

  async partyLink(groupId: string, path: string): Promise<string> {
    return (await this.call<{ url: string }>(API.togetherLink, { method: 'POST', body: JSON.stringify({ groupId, path }) })).url;
  }
  openParty(ticket: string): Promise<{ groupId: string; path: string }> {
    return this.call<{ groupId: string; path: string }>(API.togetherParty, { method: 'POST', body: JSON.stringify({ ticket }) });
  }
  tvOpen(name: string): Promise<{ code: string; expiresAt: number }> {
    return this.call(API.partyTv, { method: 'POST', body: JSON.stringify({ name }) });
  }
  tvPoll(code: string): Promise<{ invite: string | null }> {
    return this.call(`${API.partyTv}/${encodeURIComponent(code)}`);
  }
  async tvList(): Promise<{ code: string; name: string; ageSec: number }[]> {
    return (await this.call<{ tvs: { code: string; name: string; ageSec: number }[] }>(API.partyTvs)).tvs;
  }
  async tvSend(code: string, invite: string): Promise<void> {
    await this.call(`${API.partyTv}/${encodeURIComponent(code)}`, { method: 'POST', body: JSON.stringify({ invite }) });
  }

  async leave(): Promise<void> {
    await this.command({ cmd: 'leave' });
    this.playlistItemId = undefined;
    this.setGroup(null, { change: 'ended', echo: true });
  }

  async setQueue(itemId: string, startSec: number): Promise<void> {
    await this.command({ cmd: 'queue', itemId, positionSec: startSec });
  }
  async pause(): Promise<void> {
    this.sent.set('pause', this.now());
    await this.command({ cmd: 'pause' });
  }
  async unpause(): Promise<void> {
    this.sent.set('unpause', this.now());
    await this.command({ cmd: 'unpause' });
  }
  async seek(positionSec: number): Promise<void> {
    this.sent.set('seek', this.now());
    await this.command({ cmd: 'seek', positionSec });
  }
  /** this member has buffered enough at `positionSec` (after a seek / join / stall): the group may go on */
  async ready(positionSec: number, isPlaying: boolean): Promise<void> {
    if (!this.group) return;
    await this.command({ cmd: 'ready', positionSec, isPlaying, playlistItemId: this.playlistItemId });
  }
  /** this member stalled: the group waits for it */
  async buffering(positionSec: number, isPlaying: boolean): Promise<void> {
    if (!this.group) return;
    await this.command({ cmd: 'buffering', positionSec, isPlaying, playlistItemId: this.playlistItemId });
  }

  private async command(body: Record<string, unknown>): Promise<void> {
    await this.call(API.togetherCommand, { method: 'POST', body: JSON.stringify(body) });
  }

  subscribe(cb: (e: TogetherEvent) => void): () => void {
    this.listeners.add(cb);
    if (this.listeners.size === 1) this.connect();
    return () => {
      this.listeners.delete(cb);
      if (!this.listeners.size) this.disconnect();
    };
  }

  private connect() {
    clearTimeout(this.retryTimer);
    // EventSource can't send headers: trade the session for a single-use 60 s token first
    this.call<{ token: string }>(API.togetherToken, { method: 'POST' }).then(
      ({ token }) => {
        if (!this.listeners.size) return;
        const es = this.openEvents(token);
        this.es = es;
        es.addEventListener('open', () => (this.failures = 0));
        es.addEventListener('SyncPlayCommand', (m) => this.receive('SyncPlayCommand', m.data));
        es.addEventListener('SyncPlayGroupUpdate', (m) => this.receive('SyncPlayGroupUpdate', m.data));
        es.addEventListener('error', () => {
          // the stream dropped (BFF restart, token spent, Jellyfin socket down): a fresh token and a new stream
          if (this.es !== es) return;
          es.close();
          this.es = null;
          this.retry();
        });
      },
      () => this.retry(),
    );
  }
  private retry() {
    if (!this.listeners.size) return;
    const ms = TOGETHER_RETRY_MS[Math.min(this.failures++, TOGETHER_RETRY_MS.length - 1)];
    this.retryTimer = setTimeout(() => this.connect(), ms);
  }
  private disconnect() {
    clearTimeout(this.retryTimer);
    this.es?.close();
    this.es = null;
    this.failures = 0;
  }

  /** one SSE message (public for tests) */
  receive(type: 'SyncPlayCommand' | 'SyncPlayGroupUpdate', raw: string | undefined): void {
    let d: Record<string, unknown>;
    try {
      d = JSON.parse(raw ?? '') as Record<string, unknown>;
    } catch {
      return;
    }
    if (!d || typeof d !== 'object') return;
    const gid = typeof d.GroupId === 'string' ? d.GroupId : undefined;
    if (type === 'SyncPlayCommand') {
      if (this.group && gid && gid !== this.group.id) return;
      if (typeof d.PlaylistItemId === 'string') this.playlistItemId = d.PlaylistItemId;
      const positionSec = (Number(d.PositionTicks) || 0) / 1e7;
      const kind = d.Command === 'Pause' ? 'pause' : d.Command === 'Unpause' ? 'unpause' : d.Command === 'Seek' ? 'seek' : null;
      if (!kind) return;
      const at = this.sent.get(kind);
      const echo = at !== undefined && this.now() - at < ECHO_MS;
      if (echo) this.sent.delete(kind);
      this.emit({ type: kind, positionSec, echo });
      return;
    }
    const data = d.Data as unknown;
    switch (d.Type) {
      case 'GroupJoined':
        this.setGroup(groupFrom((data ?? {}) as GroupInfo, this.group));
        return;
      case 'UserJoined':
      case 'UserLeft': {
        if (!this.group || (gid && gid !== this.group.id)) return;
        const who = typeof data === 'string' ? data : undefined;
        const others = this.group.participants.filter((p) => p !== who);
        const participants = d.Type === 'UserJoined' && who ? [...others, who] : others;
        this.setGroup({ ...this.group, participants }, { from: who, change: d.Type === 'UserJoined' ? 'joined' : 'left' });
        return;
      }
      case 'GroupLeft':
      case 'NotInGroup':
      case 'GroupDoesNotExist':
        if (!this.group || (gid && gid !== this.group.id)) return;
        this.playlistItemId = undefined;
        this.setGroup(null, { change: 'ended' });
        return;
      case 'StateUpdate': {
        if (!this.group || (gid && gid !== this.group.id)) return;
        const st = (data as { State?: string } | undefined)?.State;
        this.setGroup({ ...this.group, state: (st as WatchGroup['state']) ?? this.group.state });
        return;
      }
      case 'PlayQueue': {
        const q = data as { Playlist?: { PlaylistItemId?: string }[]; PlayingItemIndex?: number } | undefined;
        const item = q?.Playlist?.[q.PlayingItemIndex ?? 0];
        if (item?.PlaylistItemId) this.playlistItemId = item.PlaylistItemId;
        return;
      }
      default:
        return;
    }
  }

  /** the playlist item the group plays (Ready / Buffering carry it) — for tests */
  get playingItem(): string | undefined {
    return this.playlistItemId;
  }
}
