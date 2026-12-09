// Watch party with the TV app's own player in front (Fire TV, Google TV, Shield, Zidoo: "party:1"). The party engine
// keeps running here, in the web app behind the native player. This module is the engine's player for that case:
//   native → party: the viewer's play / pause / seek / reactions and how playback goes (`party` events, core/Party.kt)
//   party → native: play / pause / seek, chat lines and the status pill (`evsiuNative.party(json)`)
// It is loaded only when a party is on, so the first-load bundle doesn't carry it.
import type { NavigateFunction } from 'react-router-dom';
import type { PartyTitle } from '../../../shared/party';
import type { CinemaSource, PlaybackSession } from '../../../shared/types';
import type { ChatLine, PartyPlayer } from './engine';
import { partyHub, type PartyView } from './session';

export interface NativePartyEvent {
  act: 'play' | 'pause' | 'seek' | 'stall' | 'ready' | 'pos' | 'react';
  positionSec: number;
  playing?: boolean;
  emoji?: string;
}

/** how long a stall must last before the other homes are asked to wait (the web player uses the same) */
const STALL_AFTER_MS = 1200;

export function statusText(v: PartyView): string {
  if (v.status === 'off') return '';
  const n = Math.max(1, v.members.length);
  const extra = v.status === 'reconnecting' || v.status === 'connecting' ? ' · reconnecting' : v.waiting.length ? ` · waiting for ${v.waiting.join(', ')}` : '';
  return `Party · ${n}${extra}`;
}

/** what the TV shows of a chat line (it is drawn as plain text natively, never as markup) */
export function lineCommand(l: ChatLine): { cmd: 'line'; name: string; text: string; sys: boolean; mine: boolean } {
  return { cmd: 'line', name: l.name, text: l.text, sys: !!l.system, mine: !!l.mine };
}

/** the party's title for this session: the episode comes from the play route (`?episode=`) */
export async function sessionTitle(s: PlaybackSession, source: Pick<CinemaSource, 'getTitle'>, episodeId: string | null): Promise<PartyTitle> {
  const base: PartyTitle = { kind: episodeId ? 'show' : 'movie', id: s.titleId, name: s.title, ...(s.durationSec ? { durationSec: Math.round(s.durationSec) } : {}) };
  try {
    const t = await source.getTitle(episodeId ? 'show' : 'movie', s.titleId);
    const ep = episodeId ? t.seasons?.flatMap((x) => x.episodes).find((e) => e.id === episodeId || e.jellyfinId === episodeId) : undefined;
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
  source: Pick<CinemaSource, 'getTitle'>;
  episodeId: string | null;
  send: (json: string) => void;
  closePlayer: () => void;
  nav: NavigateFunction;
  now?: () => number;
}): NativeParty {
  const now = o.now ?? Date.now;
  const mirror = { pos: o.session.startSec, playing: false, at: now() };
  const set = (pos: number, playing: boolean) => {
    mirror.pos = pos;
    mirror.playing = playing;
    mirror.at = now();
  };
  const send = (c: object) => {
    try {
      o.send(JSON.stringify(c));
    } catch {
      /* the player closed meanwhile */
    }
  };
  let title: PartyTitle = { kind: o.episodeId ? 'show' : 'movie', id: o.session.titleId, name: o.session.title };
  const player: PartyPlayer = {
    pos: () => (mirror.playing ? mirror.pos + (now() - mirror.at) / 1000 : mirror.pos),
    playing: () => mirror.playing,
    play: () => {
      if (mirror.playing) return;
      set(player.pos(), true);
      send({ cmd: 'play' });
    },
    pause: () => {
      if (!mirror.playing) return;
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
  });

  // party → TV: new chat lines and the status pill
  let shown = new Set(partyHub.current.lines.map((l) => l.id));
  let pill = '';
  const paint = (v: PartyView) => {
    const text = statusText(v);
    if (text !== pill) send({ cmd: 'status', text });
    pill = text;
  };
  paint(partyHub.current);
  const unsub = partyHub.subscribe((v, e) => {
    if (v.status === 'off') {
      send({ cmd: 'end' });
      pill = '';
      return;
    }
    paint(v);
    if (e?.type === 'chat') {
      for (const l of e.lines) if (!shown.has(l.id)) send(lineCommand(l));
      shown = new Set(e.lines.map((l) => l.id));
    }
    if (e?.type === 'applied') send({ cmd: 'line', name: '', text: `${e.by} ${e.what === 'pause' ? 'paused' : e.what === 'seek' ? 'skipped' : 'pressed play'}`, sys: true, mine: false });
    if (e?.type === 'navigate') {
      // another home went on to the next (or previous) episode: this TV follows
      void o.source.getTitle('show', o.session.titleId).then((t) => {
        const ep = t.seasons?.find((x) => x.number === e.title.season)?.episodes.find((x) => x.number === e.title.episode);
        if (!ep || closed) return;
        o.closePlayer();
        o.nav(`/play/${encodeURIComponent(o.session.titleId)}?episode=${encodeURIComponent(ep.id)}&flow=1`, { replace: true });
      });
    }
  });

  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  let stalled = false;
  return {
    event(e) {
      if (closed) return;
      const playing = e.playing ?? mirror.playing;
      set(e.positionSec, playing);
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
      if (!closed) set(positionSec, playing);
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
