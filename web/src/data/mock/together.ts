// Mock "Watch Together": SyncPlay semantics over BroadcastChannel, so two tabs of the demo really stay in sync.
import { API } from '../../../../shared/api';
import type { WatchGroup, WatchTogether } from '../../../../shared/types';
import { load, save } from '../store';

type Msg = { type: 'pause' | 'unpause' | 'seek' | 'group'; positionSec?: number; group?: WatchGroup; from?: string };

export class MockTogether implements WatchTogether {
  private ch: BroadcastChannel | null = (() => {
    // opaque-origin previews can refuse BroadcastChannel; Watch Together then works within this tab only
    try {
      return typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('evsiu-together') : null;
    } catch {
      return null;
    }
  })();
  private group: WatchGroup | null = null;
  private listeners = new Set<(e: Msg) => void>();

  constructor(private me: () => string) {
    if (this.ch) this.ch.onmessage = (m: MessageEvent<Msg>) => this.receive(m.data);
  }

  private receive(e: Msg) {
    if (e.type === 'group' && e.group) {
      const groups = load<WatchGroup[]>('together.groups', []).filter((g) => g.id !== e.group!.id);
      save('together.groups', [...groups, e.group]);
      if (this.group?.id === e.group.id) this.group = e.group;
    }
    if (this.group && (e.type !== 'group' || e.group?.id === this.group.id)) for (const l of this.listeners) l(e);
  }

  private send(e: Msg) {
    this.ch?.postMessage({ ...e, from: this.me() });
  }

  async list(): Promise<WatchGroup[]> {
    return load<WatchGroup[]>('together.groups', []);
  }
  async create(name: string): Promise<WatchGroup> {
    const g: WatchGroup = { id: `g-${Math.random().toString(36).slice(2, 8)}`, name, participants: [this.me()], state: 'Idle' };
    this.group = g;
    save('together.groups', [...(await this.list()), g]);
    this.send({ type: 'group', group: g });
    return g;
  }
  async join(groupId: string): Promise<WatchGroup> {
    const g = (await this.list()).find((x) => x.id === groupId);
    if (!g) throw new Error('Group not found');
    this.group = { ...g, participants: [...new Set([...g.participants, this.me()])] };
    this.receive({ type: 'group', group: this.group });
    this.send({ type: 'group', group: this.group });
    return this.group;
  }
  // the demo's link is the group and page in the clear (nothing to sign: it never leaves this browser)
  async partyLink(groupId: string, path: string): Promise<string> {
    return `${location.origin}/party/${encodeURIComponent(btoa(JSON.stringify({ g: groupId, p: path })))}`;
  }
  // TV pairing: the mock server keeps the codes (two browsers have to meet somewhere), server/src/party/pairing.ts
  private async tv<T>(path: string, body?: object): Promise<T> {
    const r = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
    const j = (await r.json().catch(() => ({}))) as T & { error?: string };
    if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
    return j;
  }
  tvOpen(name: string) {
    return this.tv<{ code: string; expiresAt: number }>(API.partyTv, { name });
  }
  tvPoll(code: string) {
    return this.tv<{ invite: string | null }>(`${API.partyTv}/${encodeURIComponent(code)}`);
  }
  async tvList() {
    return (await this.tv<{ tvs: { code: string; name: string; ageSec: number }[] }>(API.partyTvs)).tvs;
  }
  async tvSend(code: string, invite: string) {
    await this.tv(`${API.partyTv}/${encodeURIComponent(code)}`, { invite });
  }
  async openParty(ticket: string): Promise<{ groupId: string; path: string }> {
    try {
      const t = JSON.parse(atob(decodeURIComponent(ticket))) as { g: string; p: string };
      if (typeof t.g === 'string' && typeof t.p === 'string' && t.p.startsWith('/play/')) return { groupId: t.g, path: t.p };
    } catch {
      /* fall through */
    }
    throw new Error('This watch-party link has expired. Ask for a new one.');
  }
  async leave(): Promise<void> {
    if (!this.group) return;
    const g = { ...this.group, participants: this.group.participants.filter((p) => p !== this.me()) };
    this.send({ type: 'group', group: g });
    this.group = null;
  }
  async setQueue(_itemId: string, startSec: number): Promise<void> {
    this.send({ type: 'seek', positionSec: startSec });
  }
  async pause(): Promise<void> {
    this.send({ type: 'pause' });
  }
  async unpause(): Promise<void> {
    this.send({ type: 'unpause' });
  }
  async seek(positionSec: number): Promise<void> {
    this.send({ type: 'seek', positionSec });
  }
  subscribe(cb: (e: Msg) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  current(): WatchGroup | null {
    return this.group;
  }
}
