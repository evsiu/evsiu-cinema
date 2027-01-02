// Subtitles made from the sound (Edison, 30 Dec 2026: on every server, only for a title no subtitle site has any for). The server listens to
// the film with a speech model (server/src/playback/speechsubs.ts) and writes what it hears. Pure parts; tests in tests/unit/speech-subs.test.ts.
import { lang2 } from '../lang-codes';
import { WIN_SEC, type Cue } from './cuewindow';

/** the languages the model (Whisper) was taught, two-letter codes; its quality differs a lot between them */
const HEARD = new Set(('en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt ln ha ba su').split(' '));

/** the model's code for a sound track's language; 'auto' when the track doesn't say; undefined for a language it was never taught */
export function speechLang(code?: string | null): string | undefined {
  const c = (code ?? '').toLowerCase().trim();
  if (!c || c === 'und' || c === 'xx' || c === 'orig') return 'auto';
  const two = lang2(c).split('-')[0]!;
  if (two === 'nb') return 'no';
  if (two === 'jv') return 'jw';
  if (two === 'cn' || two === 'yue' || two === 'cmn') return 'zh';
  return HEARD.has(two) ? two : undefined;
}

export interface Heard {
  start: number;
  end: number;
  text: string;
  /** how sure the model is that nobody speaks here (0 to 1) */
  silent?: number;
}

/** what the model writes over music, silence and end credits, learned from the subtitles it was taught with: nobody said it */
const MADE_UP = /^(thanks? (you )?(so much )?for watching[.!]*|(please )?(like and )?subscribe.*|subtitles? (by|made by|created by).*|.*amara\.org.*|sous-titr(es|age).*|untertitel (der|von|im).*|字幕.*|ご視聴ありがとうございました。?|www\..*|you|\.+)$/i;
/** sounds the model names instead of words: [Music], (sighs), *laughs*, ♪ */
const SOUND = /\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|（[^）]*）|[♪♫🎵🎶]+/gu;

const LINE = 42;
const wide = (s: string) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}]/u.test(s);
const lineMax = (s: string) => (wide(s) ? 18 : LINE);

/** a text in pieces of at most two lines, cut at a sentence's end or a space (scripts without spaces: anywhere) */
function pieces(text: string): string[] {
  const max = lineMax(text) * 2;
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const head = rest.slice(0, max + 1);
    const stop = Math.max(...['. ', '? ', '! ', ', ', '。', '？', '！', '、'].map((p) => head.lastIndexOf(p)));
    const space = head.lastIndexOf(' ');
    const at = stop > max * 0.4 ? stop + 1 : space > max * 0.4 ? space : max;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** one subtitle in one or two lines, as even as its words allow */
export function twoLines(text: string): string {
  if (text.length <= lineMax(text)) return text;
  const mid = text.length / 2;
  let at = -1;
  for (let i = text.indexOf(' '); i >= 0; i = text.indexOf(' ', i + 1)) if (at < 0 || Math.abs(i - mid) < Math.abs(at - mid)) at = i;
  if (at < 0) return wide(text) ? `${text.slice(0, Math.ceil(mid))}\n${text.slice(Math.ceil(mid))}` : text;
  return `${text.slice(0, at)}\n${text.slice(at + 1)}`;
}

/**
 * what was heard (times in the film) as subtitles: sound names and made-up lines out, a line said over and over by a stuck model once, long
 * ones in pieces that share its time by length, none shorter than a reader needs or longer than it stays true
 */
export function speechCues(heard: Heard[]): Cue[] {
  const out: Cue[] = [];
  let last = '';
  let same = 0;
  for (const h of [...heard].sort((a, b) => a.start - b.start)) {
    const text = h.text.replace(SOUND, ' ').replace(/\s+/g, ' ').replace(/^[-–—]\s*$/, '').trim();
    if (!/[\p{L}\p{N}]/u.test(text) || MADE_UP.test(text) || (h.silent ?? 0) > 0.8 || !(h.end > h.start)) continue;
    const plain = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    same = plain === last ? same + 1 : 0;
    last = plain;
    // "No. No." is speech; a third time in a row is the model stuck on one line
    if (same >= 2) continue;
    const parts = pieces(text);
    const total = parts.reduce((n, p) => n + p.length, 0);
    // a line heard at the start of a long quiet stretch doesn't stay up through it
    const span = Math.min(h.end - h.start, Math.max(1.5, total / 9 + 1));
    let t = h.start;
    for (const p of parts) {
      const d = (span * p.length) / total;
      out.push({ start: t, end: t + d, text: twoLines(p) });
      t += d;
    }
  }
  // time to read: a short line stays a second, but never into the next one
  return out.map((c, i) => {
    const next = out[i + 1]?.start ?? Infinity;
    return { ...c, end: Math.min(next, Math.max(c.end, c.start + 1)) };
  }).filter((c) => c.end - c.start > 0.05);
}

/** the windows one listening pass covers: the first ask alone (its lines are waited for), then one, two, and from there four at a
 *  time (fewer cut words; speechsubs.ts prepareAhead) */
export const SPEECH_BLOCK = 4;
/** read a little past both ends, so a word on the edge is heard whole */
export const SPEECH_PAD = 1;
export const speechSpan = (win: number, n: number): { from: number; len: number } => {
  const from = Math.max(0, win * WIN_SEC - SPEECH_PAD);
  return { from, len: (win + n) * WIN_SEC + SPEECH_PAD - from };
};

/** the cues of one pass by window: each belongs to the window it starts in, so none is shown twice */
export function byWindow(cues: Cue[], win: number, n: number): Map<number, Cue[]> {
  const m = new Map<number, Cue[]>();
  for (let w = win; w < win + n; w++) m.set(w, cues.filter((c) => c.start >= w * WIN_SEC && c.start < (w + 1) * WIN_SEC));
  return m;
}
