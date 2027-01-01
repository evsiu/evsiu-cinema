// Watch party with the TV app's own player in front (Fire TV, Google TV, Shield, Zidoo: "party:1"). The party engine
// keeps running here, in the web app behind the native player. This module is the engine's player for that case:
//   native → party: the viewer's play / pause / seek / reactions and how playback goes (`party` events, core/Party.kt)
//   party → native: play / pause / seek, chat lines and the status pill (`evsiuNative.party(json)`)
// It is loaded only when a party is on, so the first-load bundle doesn't carry it.
import type { NavigateFunction } from 'react-router-dom';
import type { PartyTitle } from '../../../shared/party';
import type { CinemaSource, Episode, PlaybackSession } from '../../../shared/types';
import { everyEpisode, withSpecials } from '../data/specials';
import type { PartyPlayer } from './engine';
import { PARTY_FULL, partyHub, type PartyView } from './session';

export interface NativePartyEvent {
  act: 'play' | 'pause' | 'seek' | 'stall' | 'ready' | 'pos' | 'react';
  positionSec: number;
  playing?: boolean;
  emoji?: string;
}

/** how long a stall must last before the other homes are asked to wait (the web player uses the same) */
const STALL_AFTER_MS = 1200;
/** the TV reports where it is every 2 s while playing (core/Party.kt POS_EVERY_MS): the clock here runs on no further than this */
const RUN_ON_MS = 3500;
/** a TV doing the opposite of the party for this long is told again */
const OFF_MS = 3000;

export function statusText(v: PartyView): string {
  if (v.status === 'off') return '';
  const n = Math.max(1, v.members.length);
  const extra = v.status === 'reconnecting' || v.status === 'connecting' ? ' · reconnecting' : v.waiting.length ? ` · waiting for ${v.waiting.join(', ')}` : '';
  return `Party · ${n}${extra}`;
}

/** the party's title for this session: the episode comes from the play route (`?episode=`) */
export async function sessionTitle(s: PlaybackSession, source: Pick<CinemaSource, 'getTitle' | 'titleSpecials'>, episodeId: string | null): Promise<PartyTitle> {
  const base: PartyTitle = { kind: episodeId ? 'show' : 'movie', id: s.titleId, name: s.title, ...(s.durationSec ? { durationSec: Math.round(s.durationSec) } : {}) };
  try {
    const mine = (e: Episode) => e.id === episodeId || e.jellyfinId === episodeId;
    const got = await source.getTitle(episodeId ? 'show' : 'movie', s.titleId);
    const t = episodeId ? await withSpecials(source, got, mine) : got;
    const ep = episodeId ? everyEpisode(t).find(mine) : undefined;
    return { ...base, kind: t.kind === 'show' || ep ? 'show' : 'movie', name: t.title ?? base.name, ...(ep ? { season: ep.season, episode: ep.number } : {}) };
  } catch {
    return base;
  }
}

export interface NativeParty {
  /** a `party` event from the native player */
  event(e: NativePartyEvent): void;
  /** the native player reported progress / pause / start (keeps the position fresh between `pos` events) */
  progress(positionSec: number, playing: boolean): void;
  /** the native player closed */
  close(): void;
}

/**
 * Attach the open native player to the party. `send` is `evsiuNative.party`; `closePlayer` closes the native player
 * when another home moves the party to the next episode.
 */
export function attachNative(o: {
  session: PlaybackSession;
  source: Pick<CinemaSource, 'getTitle' | 'titleSpecials'>;
  episodeId: string | null;
  send: (json: string) => void;
  closePlayer: () => void;
  nav: NavigateFunction;
  now?: () => number;
}): NativeParty {
  const now = o.now ?? Date.now;
  const mirror = { pos: o.session.startSec, playing: false, at: now() };
  const set = (pos: number, playing: boolean, reported = false) => {
    const flip = playing !== mirror.playing;
    mirror.pos = pos;
    mirror.playing = playing;
    mirror.at = now();
    // the TV's player started (or stopped) on its own, e.g. once its first picture is up: if it keeps the party's time,
    // the others (a phone remote) hear it now, not at the next press
    if (flip && reported) {
      if (attached) partyHub.engineRef?.restate();
      else restateOnAttach = true;
    }
    if (reported) keepUp(playing);
  };
  // a play or pause this TV did not act on (still loading, a menu open): told again while it keeps doing the opposite. The
  // viewer's own press is the party's newest word, so it never counts as the opposite
  let offSince: number | null = null;
  const keepUp = (playing: boolean) => {
    const e = attached ? partyHub.engineRef : null;
    const wants = e?.wants() ?? null;
    if (!e || wants === null || wants === playing || stalled) return void (offSince = null);
    offSince ??= now();
    if (now() - offSince < OFF_MS) return;
    offSince = null;
    e.catchUp();
  };
  let stalled = false;
  // the player can report its first picture before this TV's title details are in and it joins the party (attach below):
  // that start is stated once it joins, or the others would see the party paused until someone pressed something
  let attached = false;
  let restateOnAttach = false;
  const send = (c: object) => {
    try {
      o.send(JSON.stringify(c));
    } catch {
      /* the player closed meanwhile */
    }
  };
  let title: PartyTitle = { kind: o.episodeId ? 'show' : 'movie', id: o.session.titleId, name: o.session.title };
  const player: PartyPlayer = {
    // (the TV tells where it is every 2 s while it plays: past RUN_ON_MS without word, the picture isn't moving, so neither is
    // this clock: a TV still loading or stuck is never stated as further on than it is)
    pos: () => (mirror.playing ? mirror.pos + Math.min(now() - mirror.at, RUN_ON_MS) / 1000 : mirror.pos),
    playing: () => mirror.playing,
    // (always sent, even when this side thinks the TV is already there: the TV only acts on a change, and a press must never
    // be lost because the two sides briefly disagreed)
    play: () => {
      set(player.pos(), true);
      send({ cmd: 'play' });
    },
    pause: () => {
      set(player.pos(), false);
      send({ cmd: 'pause' });
    },
    seek: (sec) => {
      set(sec, mirror.playing);
      send({ cmd: 'seek', sec });
    },
    title: () => title,
  };
  let closed = false;
  void sessionTitle(o.session, o.source, o.episodeId).then((t) => {
    if (closed) return;
    title = t;
    partyHub.attach(player);
    attached = true;
    // (someone joining: to where the party is, whether it is playing or paused)
    partyHub.engineRef?.catchUp();
    if (restateOnAttach) partyHub.engineRef?.restate();
    restateOnAttach = false;
  });

  // party → TV: the status pill, and a short note when someone else pauses / plays / skips. Chat never goes over the TV
  // picture (Edison, 10 Dec): the phones in the party are its chat
  let pill = '';
  const paint = (v: PartyView) => {
    const text = statusText(v);
    if (text !== pill) send({ cmd: 'status', text });
    pill = text;
  };
  paint(partyHub.current);
  const unsub = partyHub.subscribe((v, e) => {
    if (e?.type === 'full') send({ cmd: 'line', name: '', text: PARTY_FULL, sys: true, mine: false });
    if (v.status === 'off') {
      send({ cmd: 'end' });
      pill = '';
      return;
    }
    paint(v);
    if (e?.type === 'applied') send({ cmd: 'line', name: '', text: `${e.by} ${e.what === 'pause' ? 'paused' : e.what === 'seek' ? 'skipped' : 'pressed play'}`, sys: true, mine: false });
    if (e?.type === 'navigate') {
      // another home went on to the next (or previous) episode: this TV follows
      const at = (x: Episode) => x.season === e.title.season && x.number === e.title.episode;
      void o.source.getTitle('show', o.session.titleId).then((t) => withSpecials(o.source, t, at)).then((t) => {
        const ep = everyEpisode(t).find(at);
        if (!ep || closed) return;
        o.closePlayer();
        o.nav(`/play/${encodeURIComponent(o.session.titleId)}?episode=${encodeURIComponent(ep.id)}&flow=1`, { replace: true });
      });
    }
  });

  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  return {
    event(e) {
      if (closed) return;
      const playing = e.playing ?? mirror.playing;
      set(e.positionSec, playing, e.act === 'pos' || e.act === 'ready');
      const engine = partyHub.engineRef;
      switch (e.act) {
        case 'play':
          return engine?.localPlay();
        case 'pause':
          return engine?.localPause();
        case 'seek':
          return engine?.localSeek();
        case 'react':
          if (e.emoji && e.emoji.length <= 8) void engine?.chat(e.emoji);
          return;
        case 'stall':
          clearTimeout(stallTimer);
          stallTimer = setTimeout(() => {
            stalled = true;
            partyHub.engineRef?.localStall();
          }, STALL_AFTER_MS);
          return;
        case 'ready':
          clearTimeout(stallTimer);
          if (stalled) engine?.localReady();
          stalled = false;
          return;
        case 'pos':
          return;
      }
    },
    progress(positionSec, playing) {
      if (!closed) set(positionSec, playing, true);
    },
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(stallTimer);
      unsub();
      partyHub.attach(null);
    },
  };
}
