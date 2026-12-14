// Live controls for the native Android TV / Fire TV player: what the web app computes for it (the app has no sign-in of its own).
//   - the programme shape in the play spec (with ids, so Record can name the airing),
//   - a guide snapshot for the open channel (the app asks every ~minute and at a programme boundary),
//   - Record / Stop recording, the same calls and messages as LiveBar.tsx,
//   - the channel logo as an absolute same-origin image URL the app loads itself.
// Pure (the source is passed in) and unit-tested (tests/unit/native-live-ctl.test.ts).
import type { CinemaSource, ImageRef, LiveChannel, LiveProgram } from '../../../shared/types';

export interface NativeProgram {
  id: string;
  title: string;
  startMs: number;
  endMs: number;
  /** a recording is scheduled / running for this airing */
  timerId?: string;
}

export function nativeProgram(p?: LiveProgram): NativeProgram | undefined {
  const startMs = p ? Date.parse(p.start) : NaN;
  const endMs = p ? Date.parse(p.end) : NaN;
  return p && isFinite(startMs) && isFinite(endMs) ? { id: p.id, title: p.title, startMs, endMs, ...(p.timerId ? { timerId: p.timerId } : {}) } : undefined;
}

/** now / next of one channel at `nowMs`, from a guide listing; null when the channel is not in it or has nothing on */
export function guideSnapshot(channels: LiveChannel[], channelId: string, nowMs: number): { now?: NativeProgram; next?: NativeProgram } | null {
  const ch = channels.find((c) => c.id === channelId || c.altIds?.includes(channelId));
  if (!ch) return null;
  const list = ch.programs.map(nativeProgram).filter((p): p is NativeProgram => !!p).sort((a, b) => a.startMs - b.startMs);
  const now = list.find((p) => p.startMs <= nowMs && nowMs < p.endMs);
  const next = list.find((p) => p.startMs >= (now ? now.endMs : nowMs) && p.startMs > nowMs);
  if (!now && !next) return null;
  return { ...(now ? { now } : {}), ...(next ? { next } : {}) };
}

export interface RecordAnswer {
  ok: boolean;
  recording: boolean;
  timerId?: string;
  message: string;
}

/** Record / Stop recording for one airing (LiveBar.tsx: stopping cancels the timer, which keeps what was taped so far) */
export async function recordToggle(
  source: Pick<CinemaSource, 'record' | 'cancelRecording' | 'getRecordings'>,
  req: { programId: string; title: string; on: boolean; timerId?: string | null },
): Promise<RecordAnswer> {
  try {
    if (req.on) {
      const t = await source.record(req.programId);
      return { ok: true, recording: true, timerId: (t as { id?: string }).id, message: `Recording ${req.title}` };
    }
    const id = req.timerId ?? (await source.getRecordings()).scheduled.find((x) => x.programId === req.programId)?.id;
    if (!id) throw new Error('Couldn’t find this recording to stop');
    await source.cancelRecording(id);
    return { ok: true, recording: false, message: `Stopped recording ${req.title}` };
  } catch (e) {
    return { ok: false, recording: !req.on, message: (e as Error).message || 'Couldn’t change the recording' };
  }
}

export interface FavoriteAnswer {
  ok: boolean;
  favorite: boolean;
  message: string;
}

/** star / unstar the channel on the native bar (the same call and messages as LiveBar.tsx's round star) */
export async function favoriteToggle(
  source: Pick<CinemaSource, 'setChannelFavorite'>,
  req: { channelId: string; name: string; on: boolean },
): Promise<FavoriteAnswer> {
  try {
    await source.setChannelFavorite(req.channelId, req.on);
    return { ok: true, favorite: req.on, message: req.on ? `${req.name} added to favorites` : `${req.name} removed from favorites` };
  } catch {
    return { ok: false, favorite: !req.on, message: 'Couldn’t change favorites' };
  }
}

/** the logo as an absolute URL of the image proxy at a small width; none for printed (procedural) logos, the app then shows the name */
export function logoUrl(logo: ImageRef | undefined, abs: (u: string) => string): string | undefined {
  if (!logo || logo.kind !== 'url') return undefined;
  const u = abs(logo.url);
  return u.includes('/api/img?') ? `${u}&w=240` : u;
}
