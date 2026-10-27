// The music player: one engine for the whole app (it keeps playing while you browse, like a real music app).
// Two <audio> elements: the next song is loaded in the idle one and swapped in on `ended` (gapless as far as browsers allow);
// queue, shuffle, repeat, sleep timer, OS media controls (lock screen / headset keys) and "played" reports to Jellyfin.
import { useSyncExternalStore } from 'react';
import type { MusicTrack } from '../../../shared/music';

export type Repeat = 'off' | 'all' | 'one';
export interface MusicState {
  queue: MusicTrack[];
  /** index into `queue` of the current song (-1 = nothing) */
  index: number;
  playing: boolean;
  loading: boolean;
  position: number;
  duration: number;
  shuffle: boolean;
  repeat: Repeat;
  volume: number;
  muted: boolean;
  /** a label for where the queue came from ("Album · Blonde") */
  context: string;
  sleepAt: number | null;
  error: string | null;
  open: boolean;
}

const KEY = 'evsiu.music.v1';
const init: MusicState = { queue: [], index: -1, playing: false, loading: false, position: 0, duration: 0, shuffle: false, repeat: 'off', volume: 1, muted: false, context: '', sleepAt: null, error: null, open: false };
let st: MusicState = { ...init };
const subs = new Set<() => void>();
let reportPlayed: ((id: string) => void) | null = null;
let order: number[] = []; // play order (indices into queue): identity, or a shuffle that keeps the current song first
const set = (p: Partial<MusicState>) => {
  st = { ...st, ...p };
  for (const f of subs) f();
};

const els: HTMLAudioElement[] = typeof Audio === 'undefined' ? [] : [new Audio(), new Audio()];
let cur = 0;
let preloadedFor = -2;
let counted = false;
for (const a of els) a.preload = 'auto';
const active = () => els[cur];
const idle = () => els[1 - cur];

const track = () => st.queue[st.index];
const pos = () => order.indexOf(st.index);
const nextIndex = (): number => {
  if (!st.queue.length) return -1;
  if (st.repeat === 'one') return st.index;
  const p = pos() + 1;
  if (p < order.length) return order[p]!;
  return st.repeat === 'all' ? order[0]! : -1;
};
const shuffled = (n: number, first: number): number[] => {
  const a = Array.from({ length: n }, (_, i) => i).filter((i) => i !== first);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return first >= 0 ? [first, ...a] : a;
};
const rebuild = () => {
  order = st.shuffle ? shuffled(st.queue.length, st.index) : st.queue.map((_, i) => i);
};
function persist() {
  try {
    const t = track();
    localStorage.setItem(KEY, JSON.stringify({ queue: st.queue.slice(0, 200), index: Math.min(st.index, 199), position: Math.floor(st.position), shuffle: st.shuffle, repeat: st.repeat, volume: st.volume, context: st.context, ok: !!t }));
  } catch { /* storage blocked */ }
}
function load(i: number, autoplay: boolean, startAt = 0) {
  const t = st.queue[i];
  if (!t) return;
  counted = false;
  const a = active()!;
  if (preloadedFor === i && idle() && idle()!.src) {
    // the idle element already has it: swap
    a.pause();
    cur = 1 - cur;
  } else {
    a.src = t.src;
  }
  const now = active()!;
  now.volume = st.muted ? 0 : st.volume;
  if (startAt > 0) now.currentTime = startAt;
  set({ index: i, position: startAt, duration: t.durationSec, loading: true, error: null });
  preloadedFor = -2;
  if (autoplay) now.play().then(() => set({ playing: true, loading: false }), (e) => set({ playing: false, loading: false, error: e?.name === 'NotAllowedError' ? null : 'Couldn’t play this song' }));
  media(t);
  preloadNext();
  persist();
}
function preloadNext() {
  const n = nextIndex();
  const o = idle();
  if (!o || n < 0 || n === st.index) return;
  const t = st.queue[n];
  if (t && preloadedFor !== n) {
    o.src = t.src;
    o.load();
    preloadedFor = n;
  }
}
function media(t: MusicTrack) {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist, album: t.album, artwork: t.art ? [{ src: t.art, sizes: '400x400' }] : [] });
  } catch { /* unsupported */ }
}
const wire = (a: HTMLAudioElement) => {
  a.addEventListener('timeupdate', () => {
    if (a !== active()) return;
    set({ position: a.currentTime, duration: Number.isFinite(a.duration) && a.duration > 0 ? a.duration : st.duration });
    if (!counted && a.duration > 0 && a.currentTime > Math.min(a.duration * 0.5, 120)) {
      counted = true;
      const t = track();
      if (t) reportPlayed?.(t.id);
    }
    if (st.sleepAt && Date.now() >= st.sleepAt) {
      a.pause();
      set({ sleepAt: null, playing: false });
    }
    if (Math.floor(a.currentTime) % 5 === 0) persist();
  });
  a.addEventListener('playing', () => a === active() && set({ playing: true, loading: false }));
  a.addEventListener('pause', () => a === active() && !a.ended && set({ playing: false }));
  a.addEventListener('waiting', () => a === active() && set({ loading: true }));
  a.addEventListener('canplay', () => a === active() && set({ loading: false }));
  a.addEventListener('error', () => a === active() && a.src && set({ loading: false, playing: false, error: 'Couldn’t play this song' }));
  a.addEventListener('ended', () => {
    if (a !== active()) return;
    if (st.repeat === 'one') {
      a.currentTime = 0;
      void a.play();
      counted = false;
      return;
    }
    const n = nextIndex();
    if (n < 0) return set({ playing: false, position: 0 });
    load(n, true);
  });
};
els.forEach(wire);
if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  const h = (n: MediaSessionAction, f: MediaSessionActionHandler) => { try { ms.setActionHandler(n, f); } catch { /* unsupported */ } };
  h('play', () => music.play());
  h('pause', () => music.pause());
  h('previoustrack', () => music.prev());
  h('nexttrack', () => music.next());
  h('seekto', (d) => d.seekTime != null && music.seek(d.seekTime));
}

export const music = {
  get: () => st,
  subscribe: (f: () => void) => (subs.add(f), () => void subs.delete(f)),
  /** where "played" goes (the source's POST /api/music/played) */
  onPlayed(f: (id: string) => void) { reportPlayed = f; },
  /** play a list from a given song */
  playList(tracks: MusicTrack[], index = 0, context = '', opts: { shuffle?: boolean } = {}) {
    if (!tracks.length) return;
    const shuffle = opts.shuffle ?? st.shuffle;
    st = { ...st, queue: tracks, shuffle };
    const start = shuffle && opts.shuffle ? Math.floor(Math.random() * tracks.length) : index;
    st = { ...st, index: start, context };
    rebuild();
    preloadedFor = -2;
    load(start, true);
  },
  play() {
    if (!track()) return;
    const a = active()!;
    if (!a.src) load(st.index, true, st.position);
    else void a.play().catch(() => set({ playing: false }));
  },
  pause() { active()?.pause(); },
  toggle() { st.playing ? music.pause() : music.play(); },
  next() {
    const n = st.repeat === 'one' ? (pos() + 1 < order.length ? order[pos() + 1]! : order[0]!) : nextIndex();
    if (n >= 0) load(n, true);
    else { music.pause(); music.seek(0); }
  },
  prev() {
    if (st.position > 3 || pos() <= 0) return music.seek(0);
    load(order[pos() - 1]!, true);
  },
  seek(sec: number) {
    const a = active();
    if (!a) return;
    a.currentTime = Math.max(0, Math.min(sec, st.duration || sec));
    set({ position: a.currentTime });
  },
  setShuffle(on: boolean) { st = { ...st, shuffle: on }; rebuild(); set({ shuffle: on }); preloadedFor = -2; preloadNext(); persist(); },
  cycleRepeat() { set({ repeat: st.repeat === 'off' ? 'all' : st.repeat === 'all' ? 'one' : 'off' }); preloadedFor = -2; preloadNext(); persist(); },
  setVolume(v: number) { const x = Math.max(0, Math.min(1, v)); for (const a of els) a.volume = st.muted ? 0 : x; set({ volume: x, muted: false }); },
  toggleMute() { const m = !st.muted; for (const a of els) a.volume = m ? 0 : st.volume; set({ muted: m }); },
  /** put a song next in the queue / at its end */
  playNext(t: MusicTrack) { if (!st.queue.length) return music.playList([t], 0); const q = st.queue.slice(); q.splice(st.index + 1, 0, t); st = { ...st, queue: q }; rebuild(); set({ queue: q }); preloadedFor = -2; preloadNext(); },
  addToQueue(t: MusicTrack) { if (!st.queue.length) return music.playList([t], 0); const q = [...st.queue, t]; st = { ...st, queue: q }; rebuild(); set({ queue: q }); },
  removeAt(i: number) {
    if (i === st.index || i < 0 || i >= st.queue.length) return;
    const q = st.queue.filter((_, k) => k !== i);
    const idx = i < st.index ? st.index - 1 : st.index;
    st = { ...st, queue: q, index: idx };
    rebuild();
    set({ queue: q, index: idx });
    preloadedFor = -2;
    preloadNext();
  },
  /** mirror a like onto the queue so the player's heart follows the lists */
  setFav(id: string, on: boolean) { if (st.queue.some((t) => t.id === id)) set({ queue: st.queue.map((t) => (t.id === id ? { ...t, fav: on } : t)) }); },
  jump(i: number) { load(i, true); },
  clear() { for (const a of els) { a.pause(); a.removeAttribute('src'); a.load(); } preloadedFor = -2; set({ ...init, volume: st.volume, repeat: st.repeat, shuffle: st.shuffle }); order = []; persist(); },
  setSleep(minutes: number | null) { set({ sleepAt: minutes ? Date.now() + minutes * 60_000 : null }); },
  setOpen(open: boolean) { set({ open }); },
  /** restore the last queue (paused) */
  restore() {
    if (st.queue.length || typeof localStorage === 'undefined') return;
    try {
      const j = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { queue?: MusicTrack[]; index?: number; position?: number; shuffle?: boolean; repeat?: Repeat; volume?: number; context?: string } | null;
      if (!j?.queue?.length || typeof j.index !== 'number') return;
      st = { ...st, queue: j.queue, index: Math.min(j.index, j.queue.length - 1), shuffle: !!j.shuffle, repeat: j.repeat ?? 'off', volume: j.volume ?? 1, context: j.context ?? '' };
      rebuild();
      const t = track()!;
      set({ position: j.position ?? 0, duration: t.durationSec });
      media(t);
    } catch { /* corrupt */ }
  },
};

export function useMusic(): MusicState {
  return useSyncExternalStore(music.subscribe, music.get, music.get);
}
export const fmtTime = (s: number) => {
  const t = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const ss = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};
