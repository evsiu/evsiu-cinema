// The Hold-Select layer's content: which options a tile offers. `registerSubtiles(kind, builder)`; a tile calls useSubtiles(kind, ctx)
// and the builder turns (ctx, env) into the list. All filtering (kids profile, hide scores, offline, state of the title) happens HERE,
// before the layer opens: an empty list means the tile shakes ("No options") instead of opening an empty layer.
// Pure module (no React, no DOM) so it is unit tested directly.
import { UNDO_MS } from '../data/removed';
import { isListed } from '../data/myList';
import { playCta } from '../../../shared/resume';
import { isPlayable } from '../../../shared/availability';
import { isUnreleased } from '../../../shared/release-gate';
import { collectionById } from '../../../shared/catalog/collections';
import { serviceById } from '../../../shared/catalog/services';
import type { SportGame } from '../../../shared/sports';
import type { Episode, Genre, LiveChannel, LiveProgram, Profile, TitleSummary } from '../../../shared/types';
import type { BrandDef } from '../../../shared/catalog/brands';
import type { CollectionDef } from '../../../shared/catalog/collections';

export interface SubtileItem {
  id: string;
  label: string;
  hint?: string;
  /** an Icon name */
  icon: string;
  run: () => void | Promise<void>;
  /** destructive: drawn apart, never the first focus */
  danger?: boolean;
  /** a stable test id (default subtile-<id>) */
  testId?: string;
  /** hidden when the device is offline */
  needsNet?: boolean;
  /** hidden when Spoiler-free (hide scores) is on */
  revealsScores?: boolean;
  /** hidden on a kids profile */
  notKids?: boolean;
}

/** what the builders may call: the app's navigation and services, handed in by the hook (the builders stay pure) */
export interface SubtileEnv {
  go: (path: string) => void;
  toast: (text: string, kind?: 'ok' | 'info' | 'err', action?: { label: string; run: () => void; ms?: number }) => void;
  isKids: boolean;
  hideScores: boolean;
  online: boolean;
  setMyList: (t: TitleSummary, on: boolean) => Promise<void>;
  markWatched: (t: TitleSummary, watched: boolean, episodeId?: string) => Promise<void>;
  removeFromContinue: (titleId: string) => Promise<void>;
  /** the removal's message: says so when the file leaves the server too */
  removedLine?: (t: TitleSummary) => Promise<string>;
  /** zk-manage: undo of a removal from Up Next (absent in sources without it) */
  restoreContinue?: (titleIds: string[]) => Promise<void>;
  /** Live TV: favourite a channel, record / cancel a programme (the same calls the guide's sheet makes) */
  setChannelFavorite: (channelId: string, on: boolean) => Promise<void>;
  record: (programId: string, series?: boolean) => Promise<unknown>;
  cancelRecording: (timerId: string, series?: boolean) => Promise<void>;
  /** Sports: the followed teams ("league:teamId" keys, settings.favoriteTeams) and their saver */
  favoriteTeams: string[];
  setFavoriteTeams: (next: string[]) => void;
  /** Live TV and sports: put this channel into Multiview (app/multiview.ts) */
  addToMultiview?: (channelId: string, name: string) => void;
  /** pages refetch after a change */
  changed: () => void;
}

export interface SubtileCtxMap {
  poster: { t: TitleSummary; /** Recently played: take this title out of the list */ onRemove?: () => void; removeLabel?: string };
  top10: { t: TitleSummary; rank: number };
  continue: { t: TitleSummary; ep?: Episode; removable?: boolean; onRemoved?: () => void };
  episode: { t: TitleSummary; ep: Episode; /** on the show's own page: its way to mark an episode (at once, with Undo) */ mark?: (watched: boolean) => Promise<void>; /** not out by its listed date: "It’s already out" */ markOut?: () => void };
  genre: { g: Genre };
  brand: { brand: BrandDef };
  season: { key: string; label: string };
  collection: { def: CollectionDef };
  collectionGroup: { id: string; title: string };
  /** a sports game / event tile (league = the league id) */
  sportGame: { league: string; g: SportGame; carrier?: { id: string; name: string } };
  /** a picture in Multiview (pages/extras.tsx registers it) */
  multiview: { title: string; swap: () => void; remove: () => void; full?: () => void };
  /** a "Who's watching?" profile tile: enter / manage are the page's own handlers (PIN and admin steps stay there) */
  profile: { p: Profile; current: boolean; enter: () => void; manage?: () => void };
  /** a channel tile in Live -> Channels (p = what is on now) */
  channel: { ch: LiveChannel; p?: LiveProgram; now?: number };
  /** the focused programme cell of the guide */
  guideCell: { ch: LiveChannel; p: LiveProgram; openSheet: () => void; now: number };
}
export type SubtileKind = keyof SubtileCtxMap;
export type SubtileBuilder<K extends SubtileKind> = (ctx: SubtileCtxMap[K], env: SubtileEnv) => SubtileItem[];

const registry = new Map<SubtileKind, SubtileBuilder<never>>();

export function registerSubtiles<K extends SubtileKind>(kind: K, build: SubtileBuilder<K>): void {
  registry.set(kind, build as SubtileBuilder<never>);
}

export const registeredKinds = (): SubtileKind[] => [...registry.keys()];

/** the filter every list goes through: the per-item flags above */
export function filterItems(items: SubtileItem[], env: Pick<SubtileEnv, 'isKids' | 'hideScores' | 'online'>): SubtileItem[] {
  return items.filter((i) => !(i.notKids && env.isKids) && !(i.revealsScores && env.hideScores) && !(i.needsNet && !env.online));
}

export function buildSubtiles<K extends SubtileKind>(kind: K, ctx: SubtileCtxMap[K], env: SubtileEnv): SubtileItem[] {
  const b = registry.get(kind) as SubtileBuilder<K> | undefined;
  if (!b) return [];
  return filterItems(b(ctx, env), env);
}

// ---------- the real tile types ----------

const kindWord = (t: TitleSummary) => (t.kind === 'show' ? 'show' : 'movie');
const titlePath = (t: Pick<TitleSummary, 'kind' | 'id'>) => `/title/${t.kind}/${encodeURIComponent(t.id)}`;
const playPath = (t: Pick<TitleSummary, 'id'>, ep?: string) => `/play/${encodeURIComponent(t.id)}${ep ? `?episode=${encodeURIComponent(ep)}` : ''}`;
/** the second choice under Resume, wherever something is part-way */
const fromStart = (t: Pick<TitleSummary, 'id'>, ep: string | undefined, env: SubtileEnv): SubtileItem => ({
  id: 'restart',
  label: 'Start from beginning',
  icon: 'restart',
  run: () => env.go(`${playPath(t, ep)}${ep ? '&' : '?'}restart=1`),
});

/** shared by poster / top10: the title's own actions */
function titleItems(t: TitleSummary, env: SubtileEnv): SubtileItem[] {
  const out: SubtileItem[] = [];
  const cta = playCta({ progress: t.user?.progress, played: t.user?.played, runtimeSec: (t.runtimeMin ?? 0) * 60 });
  // a film plays; a show opens its page (seasons and episodes live there, never mid-series): the tile's own rule for Play
  if (!isUnreleased(t) && isPlayable(t.availability) && t.kind === 'movie') {
    out.push({ id: 'play', label: cta.label, hint: cta.left || undefined, icon: 'play', run: () => env.go(playPath(t)) });
    if (cta.kind === 'resume') out.push(fromStart(t, undefined, env));
  }
  out.push({ id: 'details', label: `Go to ${kindWord(t)}`, hint: t.year ? String(t.year) : undefined, icon: 'info', run: () => env.go(titlePath(t)) });
  const listed = isListed(t);
  out.push({
    id: 'list',
    label: listed ? 'Remove from My List' : 'Add to My List',
    icon: listed ? 'check' : 'plus',
    run: async () => {
      await env.setMyList(t, !listed);
      env.toast(listed ? `Removed ${t.title} from My List` : `Added ${t.title} to My List`, 'ok');
      env.changed();
    },
  });
  if (isPlayable(t.availability) && t.kind === 'movie') {
    const watched = !!t.user?.played;
    out.push({
      id: 'watched',
      label: watched ? 'Mark as unwatched' : 'Mark as watched',
      icon: watched ? 'restart' : 'eye',
      notKids: true,
      run: async () => {
        await env.markWatched(t, !watched);
        env.toast(watched ? `${t.title} marked unwatched` : `${t.title} marked watched`, 'ok');
        env.changed();
      },
    });
  }
  return out;
}

registerSubtiles('poster', ({ t, onRemove, removeLabel }, env) => {
  const out = titleItems(t, env);
  if (onRemove) out.push({ id: 'remove', testId: 'remove-recent', label: removeLabel ?? 'Remove', icon: 'close', danger: true, run: () => onRemove() });
  return out;
});
registerSubtiles('top10', ({ t }, env) => titleItems(t, env));

registerSubtiles('continue', ({ t, ep, removable, onRemoved }, env) => {
  const out: SubtileItem[] = [];
  const gated = isUnreleased(ep) || isUnreleased(t);
  const progress = ep?.user?.progress ?? t.user?.progress ?? 0;
  const runtime = (ep?.runtimeMin ?? t.runtimeMin ?? 0) * 60;
  const cta = playCta({ progress, played: ep?.user?.played ?? t.user?.played, runtimeSec: runtime });
  if (!gated) out.push({ id: 'play', label: cta.label, hint: cta.left || undefined, icon: 'play', run: () => env.go(playPath(t, ep?.id)) });
  if (!gated && cta.kind === 'resume') out.push(fromStart(t, ep?.id, env));
  out.push({ id: 'details', label: `Go to ${kindWord(t)}`, icon: 'info', run: () => env.go(titlePath(t)) });
  if (ep && !gated) {
    const watched = !!ep.user?.played;
    out.push({
      id: 'watched',
      label: watched ? 'Mark as unwatched' : 'Mark as watched',
      icon: watched ? 'restart' : 'eye',
      notKids: true,
      run: async () => {
        await env.markWatched(t, !watched, ep.id);
        env.toast(watched ? 'Marked unwatched' : 'Marked watched', 'ok');
        env.changed();
      },
    });
  }
  if (removable) {
    out.push({
      id: 'remove',
      testId: 'remove-continue',
      label: 'Remove from Continue Watching',
      icon: 'close',
      danger: true,
      run: async () => {
        try {
          await env.removeFromContinue(t.id);
        } catch (e) {
          env.toast(`Couldn’t remove ${t.title} from Continue Watching — ${(e as Error).message || 'try again'}`, 'err');
          return;
        }
        env.toast(env.removedLine ? await env.removedLine(t) : `Removed ${t.title}`, 'info', env.restoreContinue ? { label: 'Undo', ms: UNDO_MS, run: () => void env.restoreContinue!([t.id]).then(() => env.changed(), () => env.toast('Couldn’t undo', 'err')) } : undefined);
        onRemoved?.();
      },
    });
  }
  return out;
});

registerSubtiles('episode', ({ t, ep, mark, markOut }, env) => {
  const gated = isUnreleased(ep) || isUnreleased(t);
  const out: SubtileItem[] = [];
  if (markOut) out.push({ id: 'mark-out', testId: 'episode-mark-out', label: 'It’s already out', hint: 'Get it now', icon: 'check', notKids: true, run: markOut });
  if (!gated) out.push({ id: 'play', label: ep.user?.progress ? 'Resume' : 'Play', hint: `S${ep.season} · E${ep.number}`, icon: 'play', run: () => env.go(playPath(t, ep.id)) });
  if (!gated && ep.user?.progress) out.push(fromStart(t, ep.id, env));
  if (!mark) out.push({ id: 'details', label: 'Go to show', icon: 'info', run: () => env.go(titlePath(t)) });
  if (!gated) {
    const watched = !!ep.user?.played;
    out.push({
      id: 'watched',
      label: watched ? 'Mark as unwatched' : 'Mark as watched',
      icon: watched ? 'restart' : 'eye',
      notKids: true,
      run: async () => {
        if (mark) return mark(!watched);
        await env.markWatched(t, !watched, ep.id);
        env.toast(watched ? 'Marked unwatched' : 'Marked watched', 'ok');
        env.changed();
      },
    });
  }
  return out;
});

registerSubtiles('genre', ({ g }, env) => [
  { id: 'open', label: `Open ${g.name}`, icon: 'grid', run: () => env.go(`/genre/${g.id}`) },
  { id: 'movies', label: 'Movies only', icon: 'movies', run: () => env.go(`/browse?kind=movie&genre=${encodeURIComponent(g.id)}`) },
  { id: 'shows', label: 'Shows only', icon: 'shows', run: () => env.go(`/browse?kind=show&genre=${encodeURIComponent(g.id)}`) },
  { id: 'top', label: 'Top rated', icon: 'thumbUp', run: () => env.go(`/browse?genre=${encodeURIComponent(g.id)}&sort=score`) },
  { id: 'nas', label: 'Ready now', icon: 'download', run: () => env.go(`/browse?genre=${encodeURIComponent(g.id)}&where=nas`) },
]);

registerSubtiles('brand', ({ brand }, env) => {
  const out: SubtileItem[] = [{ id: 'open', label: `Open ${brand.label}`, icon: 'grid', run: () => env.go(`/brand/${brand.id}`) }];
  const svc = brand.service ? serviceById(brand.service) : undefined;
  if (svc) out.push({ id: 'service', label: `${svc.label} on its own`, hint: 'Top 10 and new', icon: 'sparkle', run: () => env.go(`/service/${svc.id}`) });
  for (const cid of brand.collections.slice(0, 3)) {
    const c = collectionById(cid);
    if (c) out.push({ id: `coll-${c.id}`, label: c.title, hint: 'Collection', icon: 'list', run: () => env.go(`/collections/${c.id}`) });
  }
  return out;
});

registerSubtiles('season', ({ key, label }, env) => [
  { id: 'open', label: `Open ${label}`, icon: 'sparkle', run: () => env.go(`/brand/${key}`) },
  { id: 'all', label: 'All collections', icon: 'list', run: () => env.go('/collections') },
]);

registerSubtiles('collection', ({ def }, env) => [
  { id: 'open', label: `Open ${def.title}`, icon: 'list', run: () => env.go(`/collections/${def.id}`) },
  { id: 'group', label: 'More like this', hint: 'Same shelf', icon: 'grid', run: () => env.go(`/collections?group=${def.group}`) },
  { id: 'all', label: 'All collections', icon: 'sparkle', run: () => env.go('/collections') },
]);

registerSubtiles('collectionGroup', ({ id, title }, env) => [
  { id: 'open', label: `Open ${title}`, icon: 'grid', run: () => env.go(`/collections?group=${id}`) },
  { id: 'all', label: 'All collections', icon: 'list', run: () => env.go('/collections') },
]);

// ---------- sports, profiles, Live TV ----------

// the sport game's options live in subtileSports.ts (loaded with the Sports pages: the league table stays out of the first load)

registerSubtiles('profile', ({ p, current, enter, manage }) => {
  const out: SubtileItem[] = [{ id: 'switch', label: current ? `Continue as ${p.name}` : `Switch to ${p.name}`, hint: p.hasPin ? 'PIN' : undefined, icon: 'people', run: enter }];
  if (manage) out.push({ id: 'manage', label: 'Manage profiles', hint: 'Admin PIN', icon: 'settings', run: manage });
  return out;
});

const watchPath = (ch: Pick<LiveChannel, 'id'>) => `/play/${encodeURIComponent(ch.id)}?channel=1`;
export const multiviewItem = (id: string, name: string, env: SubtileEnv): SubtileItem[] =>
  env.addToMultiview ? [{ id: 'multiview', label: 'Add to Multiview', hint: name, icon: 'grid4', needsNet: true, run: () => env.addToMultiview!(id, name) }] : [];
const favItem = (ch: LiveChannel, env: SubtileEnv): SubtileItem => {
  const on = !!ch.favorite;
  return {
    id: 'fav',
    label: on ? 'Remove from favorites' : 'Add to favorites',
    hint: ch.name,
    icon: on ? 'check' : 'heart',
    run: async () => {
      await env.setChannelFavorite(ch.id, !on);
      env.toast(on ? `${ch.name} removed from favorites` : `${ch.name} added to favorites`, 'ok');
      env.changed();
    },
  };
};
/** the guide invents a one-block "Live" programme for a channel with no listings: it can't be recorded */
const recordable = (p: LiveProgram, now: number) => !p.id.endsWith(':live') && Date.parse(p.end) > now;

registerSubtiles('channel', ({ ch, p, now }, env) => {
  const out: SubtileItem[] = [{ id: 'watch', label: 'Watch', hint: `${ch.number} ${ch.name}`, icon: 'play', run: () => env.go(watchPath(ch)) }];
  if (!ch.dead) out.push(...multiviewItem(ch.id, ch.name, env));
  out.push(favItem(ch, env));
  if (p && !ch.dead && recordable(p, now ?? Date.now())) {
    out.push({
      id: 'record',
      label: p.timerId ? 'Recording scheduled' : 'Record this',
      hint: p.title,
      icon: p.timerId ? 'check' : 'download',
      notKids: true,
      run: async () => {
        if (p.timerId) return env.go('/live/recordings');
        await env.record(p.id);
        env.toast(`Recording ${p.title}`, 'ok');
        env.changed();
      },
    });
  }
  return out;
});

registerSubtiles('guideCell', ({ ch, p, openSheet, now }, env) => {
  if (!ch || !p) return []; // an empty guide
  const out: SubtileItem[] = [];
  const airing = Date.parse(p.start) <= now && Date.parse(p.end) > now;
  if (airing) out.push({ id: 'watch', label: 'Watch now', hint: ch.name, icon: 'play', run: () => env.go(watchPath(ch)) });
  out.push({ id: 'details', label: 'Programme details', hint: p.title, icon: 'info', run: openSheet });
  if (airing && !ch.dead) out.push(...multiviewItem(ch.id, ch.name, env));
  if (recordable(p, now)) {
    if (p.timerId) {
      out.push({
        id: 'cancel',
        label: 'Cancel recording',
        icon: 'close',
        notKids: true,
        danger: true,
        run: async () => {
          await env.cancelRecording(p.timerId!);
          env.toast('Recording cancelled', 'ok');
          env.changed();
        },
      });
    } else {
      out.push({
        id: 'record',
        label: 'Record',
        hint: airing ? 'From now' : undefined,
        icon: 'download',
        notKids: true,
        run: async () => {
          await env.record(p.id);
          env.toast(`Recording ${p.title}`, 'ok');
          env.changed();
        },
      });
      if (p.seriesId && !p.seriesTimerId) {
        out.push({
          id: 'series',
          label: 'Record every new episode',
          icon: 'list',
          notKids: true,
          run: async () => {
            await env.record(p.id, true);
            env.toast(`Recording every new ${p.title}`, 'ok');
            env.changed();
          },
        });
      }
    }
  }
  out.push(favItem(ch, env));
  return out;
});
