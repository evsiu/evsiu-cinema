// Subtitles made from the sound (shared/subs/speech.ts, server/src/playback/speechsubs.ts): what is heard becomes readable lines, each once,
// and the listening follows the viewer.
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { byWindow, speechCues, speechLang, speechSpan, twoLines, type Heard } from '../../shared/subs/speech';
import { languageNotes } from '../../shared/subs/language-notes';
import { soundTrack } from '../../shared/subs/online';
import { plannedTranslations } from '../../shared/subs/translated';
import { SpeechSubs, wav } from '../../server/src/playback/speechsubs';
import type { Track } from '../../shared/types';

const h = (start: number, end: number, text: string, silent?: number): Heard => ({ start, end, text, ...(silent === undefined ? {} : { silent }) });

it('knows the languages the model was taught, whatever the file calls them', () => {
  expect(['eng', 'fre', 'pt-BR', 'yue', 'nob', 'tgl'].map((l) => speechLang(l))).toEqual(['en', 'fr', 'pt', 'zh', 'no', 'tl']);
  expect([undefined, 'und', ''].map((l) => speechLang(l))).toEqual(['auto', 'auto', 'auto']);
  expect(speechLang('zul')).toBeUndefined();
});

it('leaves out sounds, made-up lines and a line said over and over', () => {
  const c = speechCues([h(0, 2, ' [Music]'), h(2, 4, '(door creaks) Where is he?'), h(5, 7, 'Thanks for watching!'), h(8, 9, 'No.'), h(9, 10, 'No.'), h(10, 11, 'No.'), h(11, 12, 'No.'), h(13, 14, 'Hm', 0.95), h(20, 22, '♪♪')]);
  expect(c.map((x) => x.text)).toEqual(['Where is he?', 'No.', 'No.']);
});

it('cuts a long line in readable pieces that never overlap', () => {
  const text = 'I came here to find out what these people believe, and why they believe it. It took me a long time to get anyone to talk to me at all.';
  const c = speechCues([h(10, 19, text), h(19, 19.4, 'Yes.')]);
  expect(c.length).toBeGreaterThan(2);
  for (const x of c) for (const l of x.text.split('\n')) expect(l.length).toBeLessThanOrEqual(60);
  c.slice(1).forEach((x, i) => expect(x.start).toBeGreaterThanOrEqual(c[i]!.end - 1e-9));
  expect(c.slice(0, -1).map((x) => x.text.replace(/\n/g, ' ')).join(' ')).toBe(text);
  expect(c.at(-1)!.end - c.at(-1)!.start).toBeCloseTo(1);
  expect(twoLines('このあたりで一番古い建物はどれですか教えてください').split('\n')).toHaveLength(2);
});

it('gives every line to one window', () => {
  const m = byWindow([{ start: 29.5, end: 31, text: 'a' }, { start: 30, end: 32, text: 'b' }, { start: 95, end: 96, text: 'c' }], 0, 2);
  expect([...m].map(([w, c]) => [w, c.map((x) => x.text)])).toEqual([[0, ['a']], [1, ['b']]]);
  expect(speechSpan(0, 1)).toEqual({ from: 0, len: 31 });
  expect(speechSpan(2, 4)).toEqual({ from: 59, len: 122 });
});

it('a copy with only pictures, or nothing, is translated from what is heard; real text always wins', () => {
  const pics: Track = { index: 3, label: 'English', language: 'eng', format: 'burn-in' } as Track;
  const heard = soundTrack('en', '/x/evsiu/f/en');
  const p = plannedTranslations([pics, heard], { yours: 'fr' })!;
  expect(p.source).toBe(heard);
  expect(p.tracks.find((t) => t.language === 'fr')?.label).toBe('French · Translated');
  expect(p.tracks.some((t) => t.language === 'en')).toBe(false);
  const text: Track = { index: 4, label: 'Spanish', language: 'spa', format: 'vtt', cues: '/y' } as Track;
  expect(plannedTranslations([text, heard])!.source).toBe(text);
  const s = { audioTracks: [], subtitleTracks: [heard, ...p.tracks] };
  expect(languageNotes(s, 'en').subtitles).toContain('made from the sound');
  expect(languageNotes(s, 'fr').subtitles).toContain('translated from what is said');
});

const sec = (s: number) => Buffer.alloc(s * 32_000);
function made(o: { hold?: (lang: string, n: number) => Promise<void> } = {}) {
  const read: [number, number][] = [];
  const s = new SpeechSubs({
    dir: '/none', bin: '/none', model: { file: 'm', url: '', sha256: '', bytes: 1 }, ahead: 4,
    read: async (_f, _s, from, len) => (read.push([from, len]), sec(len)),
    hear: async (_pcm, lang) => { await o.hold?.(lang, read.length); return [h(2, 4, `line ${read.at(-1)![0]}`)]; },
  });
  return { s, read };
}

it('listens to the asked window first, then ahead of the viewer, and never twice', async () => {
  const { s, read } = made();
  expect((await s.window('f', 'a:0', 'en', 10, 1000))!.map((c) => [c.start, c.text])).toEqual([[301, 'line 299']]);
  await new Promise((r) => setTimeout(r, 20));
  expect(read).toEqual([[299, 32], [329, 32]]);
  expect(await s.window('f', 'a:0', 'en', 11, 1000)).toHaveLength(1);
  expect(await s.window('f', 'a:0', 'en', 10, 1000)).toHaveLength(1);
  await new Promise((r) => setTimeout(r, 20));
  expect(read.filter(([f]) => f === 299 || f === 329)).toHaveLength(2);
  s.close();
});

// four windows in one pass right after the first left the viewer 20 s without lines on a real server (2 Jan 2027)
it('after a start or a jump it prepares a little at a time, so the next lines are there in time', async () => {
  const { s, read } = made();
  for (let w = 10; w <= 17; w++) {
    expect(await s.window('f', 'a:0', 'en', w, 1000)).not.toBeNull();
    await new Promise((r) => setTimeout(r, 5));
  }
  expect(read).toEqual([[299, 32], [329, 32], [359, 62], [419, 122], [539, 122]]);
  s.close();
});

it('a jump goes before what was being prepared; a slow pass answers later', async () => {
  let free: () => void = () => undefined;
  const { s, read } = made({ hold: (_l, n) => (n === 2 ? new Promise((r) => (free = r)) : Promise.resolve()) });
  await s.window('f', 'a:0', 'en', 0, 1000);
  const jump = s.window('f', 'a:0', 'en', 100, 1000);
  setTimeout(() => free(), 30);
  expect(await jump).toHaveLength(1);
  expect(read[2]).toEqual([2999, 32]);
  s.close();
  const slow = made({ hold: () => new Promise((r) => setTimeout(r, 60)) });
  expect(await slow.s.window('f', 'a:0', 'en', 0, 5)).toBeNull();
  expect(await slow.s.window('f', 'a:0', 'en', 0, 1000)).toHaveLength(1);
  slow.s.close();
});

it('the model is only used when it is the expected file, and is fetched once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'evsiu-speech-'));
  const bin = join(dir, 'bin');
  writeFileSync(bin, '');
  const body = 'model';
  let asked = 0;
  const mk = (sha256: string) => new SpeechSubs({ dir: join(dir, 'speech'), bin, model: { file: 'm.bin', url: 'http://m/', sha256, bytes: 5 }, fetchImpl: (async () => (asked++, new Response(body))) as unknown as typeof fetch });
  const bad = mk('00');
  await expect(bad.prepare()).rejects.toThrow('not the one expected');
  expect(bad.usable).toBe(false);
  expect(existsSync(join(dir, 'speech', 'm.bin.part'))).toBe(false);
  const good = mk(createHash('sha256').update(body).digest('hex'));
  await good.prepare();
  await good.prepare();
  expect([good.usable, asked]).toEqual([true, 2]);
  expect(wav(Buffer.alloc(4)).subarray(0, 4).toString()).toBe('RIFF');
});
