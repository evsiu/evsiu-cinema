import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { plannedTranslations, translationSource, translationTargets, TRANSLATED_BASE } from '../../shared/subs/translated';
import { pickSubtitleTrack, startSubtitleTrack } from '../../shared/subtitle-pick';
import { languageNotes } from '../../shared/subs/language-notes';
import { chatTranslator, googleLang, googleSource, googleTranslator, parseSubtitleText, plainText, TranslatedSubs, TranslateFailed, translatorFromEnv, type Translator } from '../../server/src/playback/subtranslate';
import type { Track } from '../../shared/types';

const sub = (index: number, language: string, label: string, extra: Partial<Track> = {}): Track => ({ index, language, label, format: 'vtt', cues: `/s/${index}`, ...extra });

describe('which translated subtitle tracks a play offers', () => {
  const frank = [sub(3, 'eng', 'English'), sub(4, 'spa', 'Spanish'), sub(5, 'chi', 'Chinese (Simplified)', { variant: 'zh-hans' }), sub(6, 'eng', 'English · Forced')];

  it('one per app language the title has no real track in, made from the English track', () => {
    const p = plannedTranslations(frank)!;
    expect(p.source.index).toBe(3);
    expect(p.tracks.map((t) => t.language)).toEqual(['fr', 'de', 'it', 'pt', 'ja', 'ko', 'zh-hant']);
    expect(p.tracks.every((t) => t.label.endsWith('· Translated') && t.translated?.from === 3 && t.index >= TRANSLATED_BASE)).toBe(true);
    expect(p.tracks.find((t) => t.language === 'zh-hant')!.label).toBe('Chinese (Traditional) · Translated');
  });

  it('a plain Chinese track counts as Simplified; Traditional is still offered', () => {
    const p = plannedTranslations([sub(1, 'eng', 'English'), sub(2, 'chi', 'Chinese')])!;
    expect(p.tracks.map((t) => t.language)).not.toContain('zh-hans');
    expect(p.tracks.map((t) => t.language)).toContain('zh-hant');
  });

  it('your variant replaces its plain language (Brazilian, Cantonese)', () => {
    expect(translationTargets('pt-br')).toContain('pt-br');
    expect(translationTargets('pt-br')).not.toContain('pt');
    expect(translationTargets('zh-yue')).toContain('zh-yue');
  });

  it('never from a Forced / SDH / bitmap / duplicate track; English first, then the original language', () => {
    expect(translationSource([sub(1, 'eng', 'English · Forced'), sub(2, 'jpn', 'Japanese')], 'ja')!.index).toBe(2);
    expect(translationSource([sub(1, 'eng', 'English', { format: 'pgs' }), sub(2, 'fre', 'French'), sub(3, 'jpn', 'Japanese')], 'ja')!.index).toBe(3);
    expect(translationSource([sub(1, 'eng', 'English', { dup: true }), sub(2, 'eng', 'English · SDH')])!.index).toBe(2);
    expect(plannedTranslations([sub(1, 'eng', 'English', { format: 'pgs' })])).toBeNull();
  });

  it('a real track is picked before a translated one; a translated one when there is no real one', () => {
    const list: Track[] = [sub(2, 'fre', 'French · Forced'), { ...sub(TRANSLATED_BASE + 1, 'fr', 'French · Translated'), translated: { from: 1 } }, sub(3, 'fre', 'French')];
    expect(pickSubtitleTrack(list, 'fr')).toBe(3);
    expect(pickSubtitleTrack(list.filter((t) => t.index !== 3), 'fr')).toBe(TRANSLATED_BASE + 1);
    expect(startSubtitleTrack(list.filter((t) => t.index !== 3), 'fr', 'eng')).toBe(TRANSLATED_BASE + 1);
  });
});

describe('the translators', () => {
  it('Google: one request per batch, lines back one per line; Google language codes', async () => {
    const asked: string[] = [];
    const f = (async (url: string, init: { body: string }) => {
      asked.push(url);
      const q = decodeURIComponent(init.body.slice(2));
      return new Response(JSON.stringify([q.split('\n').map((l, i, a) => [`FR:${l}${i < a.length - 1 ? '\n' : ''}`, l])]));
    }) as unknown as typeof fetch;
    const out = await googleTranslator(f).translate(['Hello', 'Sparky, come back!'], 'zh-hant', 'en');
    expect(out).toEqual(['FR:Hello', 'FR:Sparky, come back!']);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('tl=zh-TW');
    expect(googleLang('zh-yue')).toBe('yue');
    expect(googleLang('pt-br')).toBe('pt');
    expect(googleLang('pt-pt')).toBe('pt-PT');
  });

  it('Google: a batch whose line count comes back wrong is redone line by line', async () => {
    let n = 0;
    const f = (async (_u: string, init: { body: string }) => {
      n++;
      const q = decodeURIComponent(init.body.slice(2));
      return new Response(JSON.stringify([[[q.includes('\n') ? 'merged into one' : `x${q}`, q]]]));
    }) as unknown as typeof fetch;
    expect(await googleTranslator(f).translate(['a', 'b'], 'fr')).toEqual(['xa', 'xb']);
    expect(n).toBe(3);
  });

  // 26 Dec 2026, Naruto Shippuden on a friend's server: the only track was French, tagged 'fre'. Google doesn't know 'fre' as a language and
  // answers with the text as it was sent, so "English · Translated" showed French. Every three-letter tag did that
  describe('never the source text under another language’s name', () => {
    const FR: Record<string, string> = { 'Quelle vitesse incroyable !': 'What incredible speed!', 'Je ne te laisserai pas partir.': 'I will not let you go.', 'Naruto !': 'Naruto!' };
    /** Google as measured live: a code it doesn't know, or a wrong one, gives the text back; 'fr' and 'auto' translate */
    const google = (asked: string[], was = 'fr') =>
      (async (url: string, init: { body: string }) => {
        const sl = new URL(url).searchParams.get('sl')!;
        asked.push(sl);
        const lines = decodeURIComponent(init.body.slice(2)).split('\n');
        const ok = sl === 'fr' || sl === 'auto';
        return new Response(JSON.stringify([lines.map((l, i) => [(ok ? (FR[l] ?? l) : l) + (i < lines.length - 1 ? '\n' : ''), l]), null, ok ? was : sl]));
      }) as unknown as typeof fetch;

    it('a track’s three-letter tag is asked for by the code Google knows', async () => {
      const codes = { fre: 'fr', fra: 'fr', jpn: 'ja', ger: 'de', deu: 'de', spa: 'es', ita: 'it', por: 'pt', dut: 'nl', nld: 'nl', ara: 'ar', hin: 'hi', kor: 'ko', chi: 'zh-CN', zho: 'zh-CN', rus: 'ru', nob: 'no', eng: 'en', und: 'auto', '': 'auto', qaa: 'auto', 'pt-br': 'pt', 'fr-ca': 'fr-CA', 'zh-yue': 'yue' };
      for (const [tag, want] of Object.entries(codes)) expect([tag, googleSource(tag)]).toEqual([tag, want]);
      const asked: string[] = [];
      expect(await googleTranslator(google(asked)).translate(Object.keys(FR), 'en', 'fre')).toEqual(Object.values(FR));
      expect(asked).toEqual(['fr']);
    });
    it('a wrongly tagged track: Google works the language out itself', async () => {
      const asked: string[] = [];
      expect(await googleTranslator(google(asked)).translate(Object.keys(FR), 'en', 'jpn')).toEqual(Object.values(FR));
      expect(asked).toEqual(['ja', 'auto']);
    });
    it('text that still comes back as it was is a failure; a track that is really in the wanted language is not', async () => {
      const lines = ['Une phrase que personne ne traduit.', 'Encore une autre phrase ici.'];
      await expect(googleTranslator(google([])).translate(lines, 'en', 'fre')).rejects.toBeInstanceOf(TranslateFailed);
      expect(await googleTranslator(google([], 'en')).translate(['This one was tagged wrong.', 'It is English already.'], 'en', 'fre')).toEqual(['This one was tagged wrong.', 'It is English already.']);
      const echo = (async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(lines) } }] }))) as unknown as typeof fetch;
      await expect(chatTranslator({ url: 'http://x/v1', model: 'm' }, echo).translate(lines, 'en', 'fre')).rejects.toBeInstanceOf(TranslateFailed);
    });
    it('names, numbers and short cries may stay as they are', async () => {
      expect(await googleTranslator(google([])).translate(['Naruto !', 'Sasuke !', '12', '...'], 'en', 'fre')).toEqual(['Naruto!', 'Sasuke !', '12', '...']);
    });
    it('a line the translator left empty is left out, not shown in its old language', async () => {
      const t = new TranslatedSubs({ translator: { name: 't', translate: async () => ['', 'I will not let you go.'] } });
      const vtt = await t.window('e', { kind: 'window', read: async () => 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nQuelle vitesse !\n\n00:00:03.000 --> 00:00:04.000\nJe ne te laisserai pas partir.\n' }, 'en', 0, 'fre');
      expect(vtt).toContain('I will not let you go.');
      expect(vtt).not.toContain('Quelle');
    });
  });

  it('chat endpoint: a JSON array of the same length, else an error', async () => {
    const answer = (content: string) => (async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }))) as unknown as typeof fetch;
    expect(await chatTranslator({ url: 'http://x/v1', model: 'm' }, answer('```json\n["Bonjour","Au revoir"]\n```')).translate(['Hi', 'Bye'], 'fr')).toEqual(['Bonjour', 'Au revoir']);
    await expect(chatTranslator({ url: 'http://x/v1', model: 'm' }, answer('["Bonjour"]')).translate(['Hi', 'Bye'], 'fr')).rejects.toThrow();
  });

  it('from the environment: Google by default, a chat endpoint when named, none when off', () => {
    expect(translatorFromEnv({})!.name).toBe('google');
    expect(translatorFromEnv({ NODE_ENV: 'test' })).toBeNull();
    expect(translatorFromEnv({ NODE_ENV: 'test', SUB_TRANSLATE: 'echo' })!.name).toBe('echo');
    expect(translatorFromEnv({ SUB_TRANSLATE_URL: 'http://x/v1', SUB_TRANSLATE_MODEL: 'gemini-2.5-flash' })!.name).toBe('chat:gemini-2.5-flash');
    expect(translatorFromEnv({ SUB_TRANSLATE: 'off' })).toBeNull();
  });

  it('cue text: tags and line breaks out', () => {
    expect(plainText('<i>Where are\nyou going?</i>{\\an8}')).toBe('Where are you going?');
    expect(parseSubtitleText('1\n00:00:01,500 --> 00:00:03,000\nHi\n\n2\n00:00:31,000 --> 00:00:32,000\nBye\n')).toEqual([
      { start: 1.5, end: 3, text: 'Hi' },
      { start: 31, end: 32, text: 'Bye' },
    ]);
  });
});

describe('translated windows', () => {
  const upper: Translator = { name: 't', translate: async (lines) => lines.map((l) => l.toUpperCase()) };

  it('a window of an external SRT, translated, with its file timestamps; asked twice = once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tsub-'));
    const path = join(dir, 'film.en.srt');
    writeFileSync(path, '1\n00:00:01,000 --> 00:00:02,000\nhello\n\n2\n00:00:35,000 --> 00:00:36,500\n<i>second window</i>\n');
    let calls = 0;
    const t = new TranslatedSubs({ translator: { name: 't', translate: async (l) => (calls++, upper.translate(l, 'fr')) } });
    const w1 = await t.window('k', { kind: 'file', path }, 'fr', 1);
    expect(w1).toContain('00:00:35.000 --> 00:00:36.500\nSECOND WINDOW');
    expect(w1).not.toContain('HELLO');
    await t.window('k', { kind: 'file', path }, 'fr', 1);
    expect(calls).toBe(1);
    const all = await t.track('k', { kind: 'file', path }, 'fr');
    expect(all).toContain('HELLO');
    expect(all).toContain('SECOND WINDOW');
  });

  it('an embedded track: the window read from the file, translated', async () => {
    const t = new TranslatedSubs({ translator: upper });
    const vtt = await t.window('k2', { kind: 'window', read: async (w) => (w === 2 ? 'WEBVTT\n\n00:01:01.000 --> 00:01:02.000\nhi there\n' : 'WEBVTT\n') }, 'de', 2);
    expect(vtt).toContain('00:01:01.000 --> 00:01:02.000\nHI THERE');
  });

  it('a failed translation is told apart from a file that is not ready, and is tried again next time', async () => {
    let fail = true;
    const t = new TranslatedSubs({ translator: { name: 't', translate: async (l) => { if (fail) throw new Error('down'); return l; } } });
    const src = { kind: 'window' as const, read: async () => 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nx\n' };
    await expect(t.window('k3', src, 'fr', 0)).rejects.toBeInstanceOf(TranslateFailed);
    expect(await t.window('k4', { kind: 'window', read: async () => null }, 'fr', 0)).toBeNull();
    fail = false;
    expect(await t.window('k3', src, 'fr', 0)).toContain('x');
  });
});

describe('what the Language menu says about a copy without your language', () => {
  const aud = (...l: string[]) => l.map((language, i) => ({ index: i + 1, language, label: language }) as Track);
  const made = (from: number): Track => ({ ...sub(TRANSLATED_BASE, 'en', 'English · Translated'), translated: { from } });
  it('the French copy of an anime: no English audio, and the English lines are made from French', () => {
    expect(languageNotes({ audioTracks: aud('fre', 'jpn'), subtitleTracks: [sub(5, 'fre', 'French'), made(5)] }, 'en')).toEqual({
      audio: 'This copy has no English audio.',
      subtitles: 'This copy has no English subtitles. They are translated from French.',
    });
  });
  it('says nothing when your language is there, or may be (an untagged track), or on a live channel', () => {
    expect(languageNotes({ audioTracks: aud('jpn', 'eng'), subtitleTracks: [sub(5, 'eng', 'English · SDH')] }, 'en')).toEqual({});
    expect(languageNotes({ audioTracks: aud('und'), subtitleTracks: [sub(5, 'und', 'Track 1')] }, 'en')).toEqual({});
    expect(languageNotes({ audioTracks: aud('fre'), subtitleTracks: [], live: {} }, 'en')).toEqual({});
  });
  it('forced lines are not subtitles you can read along with; other languages by their names', () => {
    expect(languageNotes({ audioTracks: aud('eng'), subtitleTracks: [sub(5, 'eng', 'English · Forced'), sub(6, 'spa', 'Spanish')] }, 'en')).toEqual({ subtitles: 'This copy has no English subtitles.' });
    expect(languageNotes({ audioTracks: aud('eng'), subtitleTracks: [sub(6, 'spa', 'Spanish')] }, 'pt-br')).toMatchObject({ audio: 'This copy has no Portuguese (Brazil) audio.' });
  });
});
