// Voice commands on the TV: what an Alexa / deep-link command turns into (a /play route). Pure; the poller is VoiceBridge.tsx.
import type { Episode, HomeData, TitleDetail } from '../../../shared/types';
import { isUnreleased } from '../../../shared/release-gate';

/** VoiceBridge's poll: every 4 s while Alexa can queue something, every 5 minutes while the server says it is off */
export const voicePollMs = (enabled: boolean | undefined): number => (enabled === false ? 5 * 60_000 : 4000);

/** GET /api/voice/pending (server/src/voice/alexa.ts VoiceCommand) */
export interface VoiceCommand {
  id: string;
  at: number;
  mode: 'play' | 'resume' | 'next';
  titleId?: string;
  kind?: 'movie' | 'show';
  title?: string;
  episodeId?: string;
  season?: number;
  episode?: number;
  heard?: string;
}

export const playRoute = (titleId: string, episodeId?: string): string => `/play/${encodeURIComponent(titleId)}${episodeId ? `?episode=${encodeURIComponent(episodeId)}` : ''}`;

function flatEpisodes(t: Pick<TitleDetail, 'seasons'>): Episode[] {
  const out: Episode[] = [];
  for (const s of t.seasons || []) for (const e of s.episodes) out.push(e);
  return out;
}

/**
 * The episode to start for a show: "play" = the one the Title page's Play button would start (the resume point / next unwatched),
 * "resume" = the same, "next" = the one after the resume point when that one is already being watched.
 */
export function pickEpisode(t: Pick<TitleDetail, 'seasons' | 'nextEpisodeId'>, mode: VoiceCommand['mode']): string | undefined {
  const eps = flatEpisodes(t);
  if (!eps.length) return undefined;
  let i = eps.findIndex((e) => e.id === t.nextEpisodeId);
  if (i < 0) i = 0;
  if (mode === 'next') {
    const cur = eps[i];
    const started = !!cur && (cur.user?.progress ?? 0) > 0.02;
    return (eps[started ? i + 1 : i] || eps[i])!.id;
  }
  return eps[i]!.id;
}

/** "resume" / "next episode" with no title: the first Continue Watching (else Up Next) entry */
export function pickFromHome(home: Pick<HomeData, 'rows'>, mode: VoiceCommand['mode']): { titleId: string; episodeId?: string } | null {
  const row = home.rows.find((r) => r.id === 'continue' && r.items.length) || home.rows.find((r) => r.id === 'upnext' && r.items.length);
  const it = row && row.items[0];
  if (!it) return null;
  if (mode !== 'next' || !it.episode) return { titleId: it.title.id, episodeId: it.episode ? it.episode.id : undefined };
  return { titleId: it.title.id, episodeId: undefined };
}

/** where a command on a show goes: its episode, or the show page when that episode is not out yet */
function showRoute(titleId: string, t: TitleDetail | null, mode: VoiceCommand['mode']): string {
  const id = t ? pickEpisode(t, mode) : undefined;
  return t && isUnreleased(flatEpisodes(t).find((e) => e.id === id)) ? `/title/show/${encodeURIComponent(titleId)}` : playRoute(titleId, id);
}

export interface VoicePlan {
  /** the route to open (replace) */
  path: string;
  /** one line for the toast */
  say: string;
}

/**
 * `getTitle` and `getHome` are only called when the command needs them. A command that can't be carried out returns null.
 */
export async function planVoice(
  c: VoiceCommand,
  api: { getTitle(kind: 'movie' | 'show', id: string): Promise<TitleDetail>; getHome(): Promise<HomeData> },
): Promise<VoicePlan | null> {
  const say = c.title ? `Alexa: ${c.title}` : `Alexa: ${c.heard || 'play'}`;
  if (!c.titleId) {
    if (c.mode === 'play') return null;
    const h = await pickFromHome(await api.getHome(), c.mode);
    if (!h) return null;
    if (c.mode === 'next') {
      const t = await api.getTitle('show', h.titleId).catch(() => null);
      return { path: showRoute(h.titleId, t, 'next'), say };
    }
    return { path: playRoute(h.titleId, h.episodeId), say };
  }
  if (c.kind === 'movie') return { path: playRoute(c.titleId), say };
  if (c.episodeId) return { path: playRoute(c.titleId, c.episodeId), say };
  const t = await api.getTitle(c.kind || 'show', c.titleId).catch(() => null);
  return { path: showRoute(c.titleId, t, c.mode), say };
}

/** GET /api/voice/resolve (server/src/voice/alexa.ts Resolution) */
export interface VoiceResolution {
  request: { title: string; mode: 'play' | 'resume' | 'next'; kind?: 'movie' | 'show'; season?: number; episode?: number; year?: number };
  decision: 'play' | 'ambiguous' | 'none' | 'resume' | 'next';
  best?: { id: string; kind: 'movie' | 'show'; title: string; year?: number };
  alternatives: { id: string; kind: 'movie' | 'show'; title: string; year?: number }[];
  episodeId?: string;
  problem?: string;
}

/** the /voice?q= route: a clear match plays, anything else lands on Search with the words typed in */
export async function planResolution(
  r: VoiceResolution,
  api: Parameters<typeof planVoice>[1],
): Promise<VoicePlan> {
  const q = r.request.title;
  const search: VoicePlan = { path: `/search?q=${encodeURIComponent(q)}`, say: r.problem || (r.decision === 'ambiguous' ? `Which ${q}?` : `Nothing found for ${q}`) };
  if (r.problem || r.decision === 'none' || r.decision === 'ambiguous') return q ? search : { path: '/', say: 'Nothing to resume' };
  const cmd: VoiceCommand = { id: 'deeplink', at: 0, mode: r.decision === 'play' ? 'play' : r.decision, titleId: r.best && r.best.id, kind: r.best && r.best.kind, title: r.best && r.best.title, episodeId: r.episodeId, heard: q };
  return (await planVoice(cmd, api)) || (q ? search : { path: '/', say: 'Nothing to resume yet' });
}

/** GET /api/alexa/status */
export interface VoiceStatus {
  enabled: boolean;
  requested: boolean;
  missing: string[];
  endpoint?: string;
  publicHttps: boolean;
  linked: boolean;
  linkedProfiles?: number;
  tvListening: boolean;
  last?: { at: number; type: string; intent?: string; result: string };
}

/** one line for Settings */
export function statusLine(s: VoiceStatus): string {
  if (!s.requested) return 'Off (the server has no Alexa set-up)';
  if (!s.enabled) return `Needs set-up: ${s.missing.join(', ')}`;
  if (!s.publicHttps) return 'Set PUBLIC_URL to the https address Alexa can reach';
  if (!s.linked) return 'Ready: link this profile in the Alexa app';
  return s.tvListening ? 'Linked · this TV is listening' : 'Linked · open evsiu Media on the TV to listen';
}
