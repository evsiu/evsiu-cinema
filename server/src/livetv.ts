// Live TV over Jellyfin's Live TV (source-agnostic): whatever tuners Jellyfin has — an HDHomeRun on an antenna,
// M3U playlists of free ad-supported streaming channels — with an XMLTV / Schedules Direct guide, and DVR
// recordings through Jellyfin timers. Every endpoint used is a @jellyfin/sdk LiveTvApi call (paths verified in
// tests/contract/livetv.test.ts):
//   GET  /LiveTv/Channels            channels (+ user favourites)
//   POST /LiveTv/Programs            the guide window (POST: hundreds of channel ids don't fit a query string)
//   GET  /LiveTv/Timers/Defaults     defaults for a recording of a programme
//   POST /LiveTv/Timers              record one airing          DELETE /LiveTv/Timers/{id}
//   POST /LiveTv/SeriesTimers        record a series            DELETE /LiveTv/SeriesTimers/{id}
//   GET  /LiveTv/Timers, /LiveTv/SeriesTimers, /LiveTv/Recordings
//   POST/DELETE /UserFavoriteItems/{channelId}                  channel favourites
//   POST /Items/{channelId}/PlaybackInfo (AutoOpenLiveStream) to tune; POST /LiveStreams/Close on stop frees the tuner
// Channel numbers like 3.1 are ATSC virtual channels from the antenna (HDHomeRun); plain numbers come from the free
// streaming (FAST) playlist (e.g. FastChannels' M3U + XMLTV). ATSC 3.0 channels with DRM can't be tuned by anything
// Jellyfin talks to, so the antenna lineup is the unencrypted ATSC 1.0 simulcast.
import type { BaseItemDto, SeriesTimerInfoDto, TimerInfoDto } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { ItemFields, ItemSortBy, SortOrder } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import type { LiveChannel, LiveInfo, LiveProgram, Recording, RecordingsData, SeriesTimer, SportsEvent, Timer } from '../../shared/types';
import { linkSportsToGuide } from '../../shared/live/guide';
import type { SwrCache } from '../../shared/swr';
import type { JellyfinAdapter } from './jellyfin';
import { jfImg } from './map';
import { HttpError } from './errors';

export interface LiveSession {
  token: string;
  userId: string;
  isKids?: boolean;
}

const jfId = (id: string) => id.replace(/^jf-/, '');

/** "7.1" style numbers are ATSC virtual channels (antenna via HDHomeRun); plain numbers come from M3U playlists */
export function channelSource(number: string | null | undefined, tunerHint?: string | null): LiveChannel['source'] {
  if (/hdhomerun|hdhr/i.test(tunerHint ?? '')) return 'antenna';
  if (/m3u/i.test(tunerHint ?? '')) return 'streaming';
  return /^\d+\.\d+$/.test(number ?? '') ? 'antenna' : 'streaming';
}

export function programFrom(p: BaseItemDto): LiveProgram {
  const ep = p.EpisodeTitle ? `${p.ParentIndexNumber && p.IndexNumber ? `S${p.ParentIndexNumber} · E${p.IndexNumber} · ` : ''}${p.EpisodeTitle}` : undefined;
  return {
    id: p.Id!, title: p.Name ?? '', start: p.StartDate ?? '', end: p.EndDate ?? '', genre: p.Genres?.[0] ?? undefined, episode: ep, overview: p.Overview ?? undefined,
    isSports: !!p.IsSports, isNews: !!p.IsNews, isKids: !!p.IsKids, isMovie: !!p.IsMovie, isNew: !!p.IsPremiere || (p.IsSeries === true && p.IsRepeat === false),
    seriesId: p.SeriesId ?? undefined, timerId: p.TimerId ?? undefined, seriesTimerId: p.SeriesTimerId ?? undefined,
  };
}

export class LiveTvService {
  constructor(private jf: JellyfinAdapter, private cache: SwrCache, private now: () => number = Date.now) {}

  /** Channels + guide: from 30 min before the current half hour, `hours` long. */
  async guide(s: LiveSession, hours = 24): Promise<LiveChannel[]> {
    const api = this.jf.liveTv(s.token);
    const start = Math.floor(this.now() / 1800_000) * 1800_000 - 1800_000;
    const end = start + Math.min(48, Math.max(1, hours)) * 3600_000;
    // hours <= 0: just the channel list (search, the channel picker): no programme query at all
    const channels = await this.cache.get(`live:ch:${s.userId}`, 60_000, async () =>
      (await api.getLiveTvChannels({ userId: s.userId, enableUserData: true, enableImages: true, imageTypeLimit: 1, enableFavoriteSorting: true, sortBy: [ItemSortBy.SortName], sortOrder: SortOrder.Ascending, isKids: s.isKids || undefined, limit: 5000 })).data.Items ?? [],
    );
    const progs = hours <= 0 ? [] : await this.cache.get(`live:pg:${s.userId}:${start}:${end}`, 120_000, async () =>
      // POST /LiveTv/Programs: hundreds of channel ids would make a GET query string too long
      (await api.getPrograms({
        getProgramsDto: {
          UserId: s.userId, ChannelIds: channels.map((c) => c.Id!).filter(Boolean), MinEndDate: new Date(start).toISOString(), MaxStartDate: new Date(end).toISOString(),
          SortBy: [ItemSortBy.StartDate], SortOrder: [SortOrder.Ascending], Fields: [ItemFields.Overview, ItemFields.Genres], EnableImages: false, Limit: 60_000, EnableTotalRecordCount: false,
        },
      })).data.Items ?? [],
    );
    const byChannel = new Map<string, LiveProgram[]>();
    for (const p of progs) if (p.ChannelId) byChannel.set(p.ChannelId, [...(byChannel.get(p.ChannelId) ?? []), programFrom(p)]);
    return channels.map((c, i) => ({
      id: `jf-${c.Id}`, number: c.ChannelNumber ?? String(i + 1), name: c.Name ?? '', logoSeed: c.Id ?? '', logo: jfImg(c.Id, 'Primary', c.ImageTags?.Primary, 240),
      source: channelSource(c.ChannelNumber), favorite: !!c.UserData?.IsFavorite, hd: !!c.IsHD, programs: byChannel.get(c.Id!) ?? [],
    }));
  }

  async favorite(s: LiveSession, channelId: string, on: boolean): Promise<void> {
    await this.jf.setFavorite(s.token, s.userId, jfId(channelId), on);
    this.cache.invalidate(`live:ch:${s.userId}`);
  }

  /** Record one airing (POST /LiveTv/Timers) or its series (POST /LiveTv/SeriesTimers), from Jellyfin's defaults. */
  async record(s: LiveSession, programId: string, series = false): Promise<Timer | SeriesTimer> {
    if (s.isKids) throw new HttpError(403, 'Kids profiles can’t schedule recordings');
    const api = this.jf.liveTv(s.token);
    const defaults = (await api.getDefaultTimer({ programId })).data;
    this.invalidate(s);
    if (series) {
      const body: SeriesTimerInfoDto = { ...defaults, RecordNewOnly: true, RecordAnyChannel: false, RecordAnyTime: true };
      await api.createSeriesTimer({ seriesTimerInfoDto: body });
      return { id: defaults.Id ?? `series-${programId}`, title: defaults.Name ?? '', channelId: defaults.ChannelId ? `jf-${defaults.ChannelId}` : undefined, channelName: defaults.ChannelName ?? undefined, newOnly: true, anyChannel: false };
    }
    const timer: TimerInfoDto = { ...defaults, ProgramId: programId };
    await api.createTimer({ timerInfoDto: timer });
    // Jellyfin assigns its own id on create: the one in `defaults` is a throwaway, and cancelling with it is a 404
    const real = await this.findTimer(s, programId).catch(() => undefined);
    return timerFrom(real ?? timer);
  }

  /** a timer by its id or by the programme it records, running ones included (isScheduled hides those) */
  private async findTimer(s: LiveSession, idOrProgram: string): Promise<TimerInfoDto | undefined> {
    const items = (await this.jf.liveTv(s.token).getTimers({})).data.Items ?? [];
    return items.find((x) => x.Id === idOrProgram) ?? items.find((x) => x.ProgramId === idOrProgram || x.ProgramInfo?.Id === idOrProgram);
  }

  async cancel(s: LiveSession, timerId: string, series = false): Promise<void> {
    const api = this.jf.liveTv(s.token);
    if (series) await api.cancelSeriesTimer({ timerId });
    else {
      try { await api.cancelTimer({ timerId }); }
      catch (e) {
        if ((e as { response?: { status?: number } }).response?.status !== 404) throw e;
        const real = await this.findTimer(s, timerId);   // a stale or programme id: stop the timer it really means
        if (!real?.Id || real.Id === timerId) throw e;
        await api.cancelTimer({ timerId: real.Id });
      }
    }
    this.invalidate(s);
  }

  /** delete a finished (or running) recording: Jellyfin removes the item and its file */
  async deleteRecording(s: LiveSession, recordingId: string): Promise<void> {
    const id = recordingId.replace(/^jf-/, '');
    if (!/^[0-9a-f]{32}$/i.test(id.replace(/-/g, ''))) throw new HttpError(400, 'Unknown recording');
    await this.jf.liveTv(s.token).deleteRecording({ recordingId: id });
    this.invalidate(s);
  }

  private invalidate(s: LiveSession) {
    this.cache.invalidate(`live:pg:${s.userId}:`);
    this.cache.invalidate(`live:rec:${s.userId}`);
  }

  async recordings(s: LiveSession): Promise<RecordingsData> {
    return this.cache.get(`live:rec:${s.userId}`, 15_000, async () => {
      const api = this.jf.liveTv(s.token);
      const [rec, timers, series] = await Promise.all([
        api.getRecordings({ userId: s.userId, enableUserData: true, enableImages: true, imageTypeLimit: 1, fields: [ItemFields.Overview], limit: 200 }).then((r) => r.data.Items ?? []),
        api.getTimers({}).then((r) => r.data.Items ?? []),
        api.getSeriesTimers({}).then((r) => r.data.Items ?? []),
      ]);
      return {
        recordings: rec.map(recordingFrom),
        scheduled: timers.map(timerFrom),
        series: series.map((t) => ({ id: t.Id ?? '', title: t.Name ?? '', channelId: t.ChannelId ? `jf-${t.ChannelId}` : undefined, channelName: t.ChannelName ?? undefined, newOnly: !!t.RecordNewOnly, anyChannel: !!t.RecordAnyChannel })),
      };
    });
  }

  /** what the player overlay needs for a channel: now / next, and a recording of the current programme (Start over) */
  async liveInfo(s: LiveSession, channelItemId: string): Promise<LiveInfo> {
    const [guide, rec] = await Promise.all([this.guide(s, 4).catch(() => [] as LiveChannel[]), this.recordings(s).catch(() => null)]);
    const ch = guide.find((c) => c.id === `jf-${channelItemId}`);
    const t = this.now();
    const idx = ch ? ch.programs.findIndex((p) => Date.parse(p.start) <= t && Date.parse(p.end) > t) : -1;
    const now = idx >= 0 ? ch!.programs[idx] : undefined;
    const startOver = now && rec ? rec.recordings.find((r) => r.channelId === `jf-${channelItemId}` && (r.programId === now.id || (Date.parse(r.start) <= Date.parse(now.start) + 60_000 && Date.parse(r.end) >= Date.parse(now.end) - 60_000))) : undefined;
    return { channelId: `jf-${channelItemId}`, number: ch?.number ?? '', name: ch?.name ?? '', ...(ch?.logo ? { logo: ch.logo } : {}), now, next: idx >= 0 ? ch!.programs[idx + 1] : undefined, startOverId: startOver?.id };
  }

  /** Sportarr events (library) → the live channel airing them */
  async linkSports(s: LiveSession, events: SportsEvent[]): Promise<SportsEvent[]> {
    const guide = await this.guide(s, 24).catch(() => [] as LiveChannel[]);
    return linkSportsToGuide(events, guide, this.now());
  }
}

function recStatus(x?: string | null): Recording['status'] {
  return x === 'InProgress' ? 'recording' : x === 'Error' || x === 'Cancelled' ? 'failed' : 'completed';
}

export function recordingFrom(r: BaseItemDto): Recording {
  return {
    id: `jf-${r.Id}`, title: r.Name ?? '', episode: r.EpisodeTitle ?? undefined, channelId: r.ChannelId ? `jf-${r.ChannelId}` : '', channelName: r.ChannelName ?? '', start: r.StartDate ?? '', end: r.EndDate ?? '',
    status: recStatus((r as { Status?: string }).Status ?? (r.IsLive ? 'InProgress' : 'Completed')), programId: (r as { ProgramId?: string }).ProgramId ?? undefined, seriesTimerId: r.SeriesTimerId ?? undefined,
    image: jfImg(r.Id, 'Primary', r.ImageTags?.Primary, 640), progress: r.UserData?.PlayedPercentage ? r.UserData.PlayedPercentage / 100 : undefined,
  };
}

export function timerFrom(t: TimerInfoDto): Timer {
  const st = t.Status;
  return {
    id: t.Id ?? '', programId: t.ProgramId ?? '', channelId: t.ChannelId ? `jf-${t.ChannelId}` : '', channelName: t.ChannelName ?? '', title: t.Name ?? '', start: t.StartDate ?? '', end: t.EndDate ?? '',
    status: st === 'InProgress' ? 'recording' : st === 'ConflictedNotOk' ? 'conflict' : 'scheduled', seriesTimerId: t.SeriesTimerId ?? undefined,
  };
}
