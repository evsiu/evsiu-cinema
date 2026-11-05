// The Hold-Select layer's content: which options a tile offers. `registerSubtiles(kind, builder)`; a tile calls useSubtiles(kind, ctx)
// and the builder turns (ctx, env) into the list. All filtering (kids profile, hide scores, offline, state of the title) happens HERE,
// before the layer opens: an empty list means the tile shakes ("No options") instead of opening an empty layer.
// Pure module (no React, no DOM) so it is unit tested directly.
import { playCta } from '../../../shared/resume';
import { isPlayable } from '../../../shared/availability';
import { isUnreleased } from '../../../shared/release-gate';
import { collectionById } from '../../../shared/catalog/collections';
import { serviceById } from '../../../shared/catalog/services';
import type { Episode, Genre, TitleSummary } from '../../../shared/types';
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
  toast: (text: string, kind?: 'ok' | 'info' | 'err') => void;
  isKids: boolean;
  hideScores: boolean;
  online: boolean;
  setMyList: (t: TitleSummary, on: boolean) => Promise<void>;
  markWatched: (t: TitleSummary, watched: boolean, episodeId?: string) => Promise<void>;
  removeFromContinue: (titleId: string) => Promise<void>;
  /** pages refetch after a change */
  changed: () => void;
}

export interface SubtileCtxMap {
  poster: { t: TitleSummary };
  top10: { t: TitleSummary; rank: number };
  continue: { t: TitleSummary; ep?: Episode; removable?: boolean; onRemoved?: () => void };
  episode: { t: TitleSummary; ep: Episode };
  genre: { g: Genre };
  brand: { brand: BrandDef };
  season: { key: string; label: string };
  collection: { def: CollectionDef };
  collectionGroup: { id: string; title: string };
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

/** shared by poster / top10: the title's own actions */
function titleItems(t: TitleSummary, env: SubtileEnv): SubtileItem[] {
  const out: SubtileItem[] = [];
  const cta = playCta({ progress: t.user?.progress, played: t.user?.played, runtimeSec: (t.runtimeMin ?? 0) * 60 });
  // a film plays; a show opens its page (seasons and episodes live there, never mid-series): the tile's own rule for Play
  if (!isUnreleased(t) && isPlayable(t.availability) && t.kind === 'movie') {
    out.push({ id: 'play', label: cta.label, hint: cta.left || undefined, icon: 'play', run: () => env.go(playPath(t)) });
  }
  out.push({ id: 'details', label: `Go to ${kindWord(t)}`, hint: t.year ? String(t.year) : undefined, icon: 'info', run: () => env.go(titlePath(t)) });
  const listed = !!t.user?.inMyList;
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

registerSubtiles('poster', ({ t }, env) => titleItems(t, env));
registerSubtiles('top10', ({ t }, env) => titleItems(t, env));

registerSubtiles('continue', ({ t, ep, removable, onRemoved }, env) => {
  const out: SubtileItem[] = [];
  const gated = isUnreleased(ep) || isUnreleased(t);
  const progress = ep?.user?.progress ?? t.user?.progress ?? 0;
  const runtime = (ep?.runtimeMin ?? t.runtimeMin ?? 0) * 60;
  const cta = playCta({ progress, played: ep?.user?.played ?? t.user?.played, runtimeSec: runtime });
  if (!gated) out.push({ id: 'play', label: cta.label, hint: cta.left || undefined, icon: 'play', run: () => env.go(playPath(t, ep?.id)) });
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
      label: 'Remove from Up Next',
      icon: 'close',
      danger: true,
      run: async () => {
        try {
          await env.removeFromContinue(t.id);
        } catch (e) {
          env.toast(`Couldn’t remove ${t.title} from Up Next — ${(e as Error).message || 'try again'}`, 'err');
          return;
        }
        env.toast(`Removed ${t.title} from Up Next`, 'info');
        onRemoved?.();
      },
    });
  }
  return out;
});

registerSubtiles('episode', ({ t, ep }, env) => {
  const gated = isUnreleased(ep) || isUnreleased(t);
  const out: SubtileItem[] = [];
  if (!gated) out.push({ id: 'play', label: ep.user?.progress ? 'Resume' : 'Play', hint: `S${ep.season} · E${ep.number}`, icon: 'play', run: () => env.go(playPath(t, ep.id)) });
  out.push({ id: 'details', label: 'Go to show', icon: 'info', run: () => env.go(titlePath(t)) });
  if (!gated) {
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
  return out;
});

registerSubtiles('genre', ({ g }, env) => [
  { id: 'open', label: `Open ${g.name}`, icon: 'grid', run: () => env.go(`/genre/${g.id}`) },
  { id: 'movies', label: 'Movies only', icon: 'movies', run: () => env.go(`/browse?kind=movie&genre=${encodeURIComponent(g.id)}`) },
  { id: 'shows', label: 'Shows only', icon: 'shows', run: () => env.go(`/browse?kind=show&genre=${encodeURIComponent(g.id)}`) },
  { id: 'top', label: 'Top rated', icon: 'thumbUp', run: () => env.go(`/browse?genre=${encodeURIComponent(g.id)}&sort=score`) },
  { id: 'nas', label: 'On your NAS', icon: 'download', run: () => env.go(`/browse?genre=${encodeURIComponent(g.id)}&where=nas`) },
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
