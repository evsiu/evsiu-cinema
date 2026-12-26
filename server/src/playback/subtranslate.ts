// Subtitles in any language: a translated track made on the fly from a real text track of the same title.
//
// Most releases carry subtitles in a handful of languages, and providers often have nothing for the rest (Bazarr, 10 Dec: Frankenweenie
// 24 missing of 48, Perfect Days 36). A translated track is offered for each app language the title has no real track in. It is made the
// way the fast subtitles are (server/src/playback/subwindow.ts): window by window at the playback position, so a pick shows at once,
// and a window is translated with the one before it as context. Translated tracks are always labelled "Translated" and are only chosen
// automatically when no real track in that language exists (shared/subtitle-pick.ts).
//
// The translator: Google Translate (no key, the one Bazarr is already set to) unless SUB_TRANSLATE_URL names an OpenAI-compatible
// chat endpoint (OpenRouter, Gemini, a local model) with SUB_TRANSLATE_KEY / SUB_TRANSLATE_MODEL. SUB_TRANSLATE=off turns it all off.
import { readFile } from 'node:fs/promises';
import { parseVtt, WIN_SEC, type Cue } from '../../../shared/subs/cuewindow';
import { variantLabel } from '../../../shared/langvariant';
import { BASE_LANGS } from '../../../shared/langvariant';
import { lang2 } from '../../../shared/lang-codes';
import { vttOf, windowCues } from './subwindow';

export interface Translator {
  name: string;
  /** one output line per input line, same order; throws when the answer can't be trusted */
  translate(lines: string[], to: string, from?: string, context?: string[]): Promise<string[]>;
}

type Fetch = typeof fetch;

/** Google's code for an app language ('zh-hans' -> 'zh-CN', 'zh-yue' -> 'yue', 'pt-pt' -> 'pt-PT'); Google's plain 'pt' is Brazilian */
export function googleLang(code: string): string {
  const c = code.toLowerCase();
  const map: Record<string, string> = { zh: 'zh-CN', 'zh-hans': 'zh-CN', 'zh-cmn': 'zh-CN', 'zh-hant': 'zh-TW', 'zh-yue': 'yue', 'pt-br': 'pt', 'pt-pt': 'pt-PT', 'fr-ca': 'fr-CA', 'fr-fr': 'fr', 'es-es': 'es', 'es-419': 'es' };
  if (map[c]) return map[c]!;
  // Google knows most languages by two letters only: 'fre' is not an error there, the text just comes back as it was sent, and a French
  // line was shown as "English" (26 Dec 2026, Naruto on a friend's server). Tracks carry the three-letter codes, so they are turned here
  const two = lang2(c);
  return map[two] ?? (two === 'nb' || two === 'nn' ? 'no' : two);
}

/** the source language to name to Google; 'auto' when the track doesn't say, or says something Google has no two-letter code for */
export function googleSource(from?: string): string {
  const g = from ? googleLang(from) : 'auto';
  return /^[a-z]{2}(-[A-Za-z]{2})?$/.test(g) || g === 'yue' ? g : 'auto';
}

/** the translator answered, but not with a translation (or not at all): never shown as the language that was asked for */
export class TranslateFailed extends Error {}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** a line that must change when it is translated: a few words (names, numbers and "OK!" may stay as they are), or a run of Chinese / Japanese text */
const wordy = (s: string) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{3,}/u.test(s) || (norm(s).match(/\p{L}{2,}/gu) ?? []).length >= 3;

/** did the text come back in the language it was sent in? Half of the real lines unchanged = nothing was translated */
export function untranslated(lines: string[], out: string[]): boolean {
  let real = 0;
  let same = 0;
  lines.forEach((l, i) => {
    if (!wordy(l)) return;
    real++;
    if (norm(l) === norm(out[i] ?? '')) same++;
  });
  return same > 0 && same * 2 >= real;
}

/** the language's name for a prompt ('Cantonese (written, Traditional characters)') */
export function languageName(code: string): string {
  const c = code.toLowerCase();
  if (c === 'zh-yue') return 'Cantonese (written Cantonese, Traditional characters)';
  if (c === 'zh' || c === 'zh-cmn') return 'Chinese (Simplified characters)';
  return variantLabel(c) ?? BASE_LANGS.find(([b]) => b === c)?.[1] ?? c;
}

/** a cue's text as one line: tags dropped (<i>, {\an8}), line breaks joined; the player wraps it again */
export const plainText = (t: string): string =>
  t
    .replace(/<[^>]+>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/\s*\n\s*/g, ' ')
    .trim();

export function googleTranslator(f: Fetch = fetch): Translator {
  /** the text, and the language Google says it was in */
  const ask = async (text: string, to: string, sl: string): Promise<{ text: string; was?: string }> => {
    const r = await f(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(googleLang(to))}&dt=t`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: `q=${encodeURIComponent(text)}`,
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`translate ${r.status}`);
    const j = (await r.json()) as [[string, string][], unknown, string?];
    return { text: (j?.[0] ?? []).map((p) => p?.[0] ?? '').join(''), ...(typeof j?.[2] === 'string' ? { was: j[2] } : {}) };
  };
  const all = async (lines: string[], to: string, sl: string): Promise<{ out: string[]; was?: string }> => {
    // one request per batch: lines joined by newlines come back one per line; if the count doesn't match, line by line
    const out: string[] = [];
    let was: string | undefined;
    for (let i = 0; i < lines.length; ) {
      const batch: string[] = [];
      let len = 0;
      while (i < lines.length && (batch.length === 0 || len + lines[i]!.length < 4000)) {
        len += lines[i]!.length + 1;
        batch.push(lines[i++]!);
      }
      const a = await ask(batch.join('\n'), to, sl);
      was = a.was ?? was;
      const got = a.text.split('\n').map((x) => x.trim());
      if (got.length === batch.length) out.push(...got);
      else for (const l of batch) out.push((await ask(l, to, sl)).text.trim());
    }
    return { out, ...(was ? { was } : {}) };
  };
  return {
    name: 'google',
    async translate(lines, to, from) {
      if (!lines.length) return [];
      const sl = googleSource(from);
      const first = await all(lines, to, sl);
      if (!untranslated(lines, first.out)) return first.out;
      // the lines came back as they were: the track's language tag may be wrong, so Google works the language out itself
      const again = sl === 'auto' ? first : await all(lines, to, 'auto');
      if (!untranslated(lines, again.out)) return again.out;
      // the track really is in the language asked for (tagged as another one): nothing to translate
      if (again.was && lang2(again.was) === lang2(to)) return again.out;
      throw new TranslateFailed('the text came back untranslated');
    },
  };
}

/** an OpenAI-compatible chat endpoint (OpenRouter, Gemini's OpenAI API, a local server): numbered lines in, a JSON array out */
export function chatTranslator(o: { url: string; key?: string; model: string }, f: Fetch = fetch): Translator {
  return {
    name: `chat:${o.model}`,
    async translate(lines, to, from, context) {
      if (!lines.length) return [];
      const sys =
        `You translate film and TV subtitles into ${languageName(to)}${from ? ` from ${languageName(from)}` : ''}. ` +
        'Keep the meaning, tone and register of spoken dialogue; keep names; keep each line short enough to read. ' +
        `Answer with only a JSON array of exactly ${lines.length} strings, one per input line, in the same order.`;
      const user = (context?.length ? `Earlier lines, for context only (do not translate):\n${context.join('\n')}\n\n` : '') + `Lines:\n${JSON.stringify(lines)}`;
      const r = await f(`${o.url.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(o.key ? { authorization: `Bearer ${o.key}` } : {}) },
        body: JSON.stringify({ model: o.model, temperature: 0, messages: [{ role: 'system', content: sys }, { role: 'user', content: user }] }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!r.ok) throw new Error(`translate ${r.status}`);
      const j = (await r.json()) as { choices?: { message?: { content?: string } }[] };
      const text = j.choices?.[0]?.message?.content ?? '';
      const arr = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)) as unknown;
      if (!Array.isArray(arr) || arr.length !== lines.length || !arr.every((x) => typeof x === 'string')) throw new Error('translate: bad answer');
      if (untranslated(lines, arr as string[])) throw new TranslateFailed('the text came back untranslated');
      return arr as string[];
    },
  };
}

/** translated subtitles are on: always, unless SUB_TRANSLATE=off; under tests only when a test names a translator (no network in CI) */
export const translationOn = (env: NodeJS.ProcessEnv): boolean => {
  const v = (env.SUB_TRANSLATE ?? '').toLowerCase();
  return v !== 'off' && (env.NODE_ENV !== 'test' || v !== '');
};

export function translatorFromEnv(env: NodeJS.ProcessEnv, f: Fetch = fetch): Translator | null {
  if (!translationOn(env)) return null;
  // tests: '[fr] line' (no network)
  if ((env.SUB_TRANSLATE ?? '').toLowerCase() === 'echo') return { name: 'echo', translate: async (lines, to) => lines.map((l) => `[${to}] ${l}`) };
  if (env.SUB_TRANSLATE_URL && env.SUB_TRANSLATE_MODEL) return chatTranslator({ url: env.SUB_TRANSLATE_URL, key: env.SUB_TRANSLATE_KEY, model: env.SUB_TRANSLATE_MODEL }, f);
  return googleTranslator(f);
}

/** SRT or WebVTT text -> cues */
export function parseSubtitleText(text: string): Cue[] {
  // SRT writes 00:01:02,345; WebVTT 00:01:02.345
  return parseVtt(text.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2'));
}

/** where a translated track's source cues come from */
export type CueSource =
  | { kind: 'window'; read: (win: number) => Promise<string | null> }
  | { kind: 'file'; path: string }
  | { kind: 'url'; fetchText: () => Promise<string | null> };

export interface TranslatedOptions {
  translator: Translator;
  /** windows / whole tracks kept in memory */
  keep?: number;
  /** translations at once (all viewers) */
  maxJobs?: number;
}

/** the cues in their new words. A line the translator left empty is left out: its old words would stand there as the wrong language */
const translatedCues = (cues: Cue[], out: string[]): Cue[] => cues.flatMap((c, i) => (out[i] ? [{ ...c, text: out[i]! }] : []));

/** translated windows and whole tracks; same ask twice = one translation */
export class TranslatedSubs {
  private cache = new Map<string, string>();
  private inflight = new Map<string, Promise<string | null>>();
  private whole = new Map<string, Promise<Cue[] | null>>();
  private running = 0;
  private queue: (() => void)[] = [];
  stats = { windows: 0, tracks: 0, hits: 0, failed: 0 };
  constructor(private o: TranslatedOptions) {}

  /** every cue of a source (file / url sources only: an embedded track is read window by window) */
  private allCues(key: string, src: CueSource): Promise<Cue[] | null> {
    const had = this.whole.get(key);
    if (had) return had;
    const p = (async () => {
      if (src.kind === 'file') return parseSubtitleText(await readFile(src.path, 'utf8'));
      if (src.kind === 'url') {
        const t = await src.fetchText();
        return t === null ? null : parseSubtitleText(t);
      }
      return null;
    })().catch(() => null);
    this.whole.set(key, p);
    while (this.whole.size > 50) this.whole.delete(this.whole.keys().next().value as string);
    void p.then((c) => c === null && this.whole.delete(key));
    return p;
  }

  private async sourceWindow(key: string, src: CueSource, win: number): Promise<Cue[] | null> {
    if (win < 0) return [];
    if (src.kind === 'window') {
      const vtt = await src.read(win);
      return vtt === null ? null : parseVtt(vtt);
    }
    const all = await this.allCues(key, src);
    return all && windowCues(all, win);
  }

  /** the translator's answer; its failures are told apart from a source that isn't readable yet (null) */
  private translate(lines: string[], to: string, from?: string, context?: string[]): Promise<string[]> {
    return this.o.translator.translate(lines, to, from, context).catch((e: Error) => {
      throw e instanceof TranslateFailed ? e : new TranslateFailed(e.message);
    });
  }

  /** window `win` of the source translated into `to`, as WebVTT; null = the source can't be read yet; throws TranslateFailed */
  window(key: string, src: CueSource, to: string, win: number, from?: string): Promise<string | null> {
    const k = `${key}|${to}|w${win}`;
    return this.once(k, async () => {
      const cues = await this.sourceWindow(key, src, win);
      if (!cues) return null;
      // the window before, untranslated, as context (a chat model keeps names and the thread of a conversation)
      const before = src.kind === 'window' ? [] : ((await this.sourceWindow(key, src, win - 1)) ?? []).slice(-6).map((c) => plainText(c.text));
      const lines = cues.map((c) => plainText(c.text));
      const out = await this.translate(lines, to, from, before);
      this.stats.windows++;
      return vttOf(translatedCues(cues, out));
    });
  }

  /** the whole source translated (native players load a whole track); file / url sources */
  track(key: string, src: CueSource, to: string, from?: string): Promise<string | null> {
    const k = `${key}|${to}|all`;
    return this.once(k, async () => {
      const cues = await this.allCues(key, src);
      if (!cues) return null;
      const out: Cue[] = [];
      // a window's worth at a time, each with the lines before it as context
      for (let i = 0; i < cues.length; i += 40) {
        const part = cues.slice(i, i + 40);
        const got = await this.translate(part.map((c) => plainText(c.text)), to, from, cues.slice(Math.max(0, i - 6), i).map((c) => plainText(c.text)));
        out.push(...translatedCues(part, got));
      }
      this.stats.tracks++;
      return vttOf(out);
    });
  }

  /** the next windows, translated ahead while the person watches (errors are dropped: the window is asked for again) */
  ahead(key: string, src: CueSource, to: string, win: number, n = 2, from?: string): void {
    for (let i = 1; i <= n; i++) void this.window(key, src, to, win + i, from).catch(() => null);
  }

  private once(k: string, make: () => Promise<string | null>): Promise<string | null> {
    const hit = this.cache.get(k);
    if (hit !== undefined) {
      this.stats.hits++;
      this.cache.delete(k);
      this.cache.set(k, hit);
      return Promise.resolve(hit);
    }
    const had = this.inflight.get(k);
    if (had) return had;
    const p = this.slot()
      .then(make)
      .then((v) => {
        if (v !== null) this.cache.set(k, v);
        while (this.cache.size > (this.o.keep ?? 600)) this.cache.delete(this.cache.keys().next().value as string);
        return v;
      })
      .catch((e: Error) => {
        this.stats.failed++;
        if (e instanceof TranslateFailed) throw e;
        return null;
      })
      .finally(() => {
        this.inflight.delete(k);
        this.running--;
        this.queue.shift()?.();
      });
    this.inflight.set(k, p);
    return p;
  }

  private slot(): Promise<void> {
    if (this.running < (this.o.maxJobs ?? 3)) {
      this.running++;
      return Promise.resolve();
    }
    return new Promise((r) => this.queue.push(() => (this.running++, r())));
  }
}

export { WIN_SEC };
