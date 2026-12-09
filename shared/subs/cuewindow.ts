// Text subtitles window by window (server/src/playback/subwindow.ts reads them; web/src/player/subs.ts shows them): shared constants + parser.
/** one window of cues, seconds. Short on purpose: a cold window reads ~WIN_SEC of the film's bitrate from the mount. */
export const WIN_SEC = 30;
/** a cue that started up to this long before the window and is still on screen is caught by starting the read earlier */
export const LEAD_SEC = 8;

export interface Cue {
  start: number;
  end: number;
  text: string;
}

const TIME = /^(?:(\d+):)?(\d{1,2}):(\d{2})\.(\d{3})$/;
function secOf(t: string): number | null {
  const m = TIME.exec(t.trim());
  if (!m) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
}

/** WebVTT text → cues (settings after the end time are dropped; ffmpeg writes none for SRT input) */
export function parseVtt(text: string): Cue[] {
  const out: Cue[] = [];
  const blocks = text.replace(/\r/g, '').split(/\n{2,}/);
  for (const b of blocks) {
    const lines = b.split('\n');
    const at = lines.findIndex((l) => l.includes('-->'));
    if (at < 0) continue;
    const [a, rest] = lines[at]!.split('-->');
    const start = secOf(a ?? '');
    const end = secOf((rest ?? '').trim().split(/\s+/)[0] ?? '');
    const body = lines.slice(at + 1).join('\n').trim();
    if (start === null || end === null || !body) continue;
    out.push({ start, end, text: body });
  }
  return out;
}


/** the window holding second `t` */
export const windowOf = (t: number): number => Math.max(0, Math.floor(t / WIN_SEC));
