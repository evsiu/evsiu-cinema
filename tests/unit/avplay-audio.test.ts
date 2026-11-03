// Samsung AVPlay audio: track list parsing, language pick, start-on-language after prepare, in-place switching, restart fallback. webapis.avplay is mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AvPlayElement, langCode, parseAudioTracks, pickAvAudio, type AVPlayApi, type AVPlayTrackInfo } from '../../web/src/player/avplay';

const info = (index: number, language: string, extra: Record<string, unknown> = {}): AVPlayTrackInfo => ({ index, type: 'AUDIO', extra_info: JSON.stringify({ language, channels: '6', fourCC: 'EAC3', ...extra }) });
const TRACKS: AVPlayTrackInfo[] = [{ index: 0, type: 'VIDEO', extra_info: '{}' }, info(1, 'eng'), info(2, 'jpn'), info(3, 'eng', { channels: '2', fourCC: 'AAC' }), { index: 4, type: 'TEXT', extra_info: '{"track_lang":"eng"}' }];

function mock(tracks: AVPlayTrackInfo[] = TRACKS) {
  let ok: () => void = () => undefined;
  const calls: string[] = [];
  const av = {
    open: vi.fn((u: string) => calls.push('open ' + u)),
    close: vi.fn(),
    prepareAsync: vi.fn((o: () => void) => { ok = o; }),
    play: vi.fn(), pause: vi.fn(), stop: vi.fn(),
    seekTo: vi.fn(),
    getCurrentTime: () => 0,
    getDuration: () => 120_000,
    getState: () => 'READY',
    setDisplayRect: vi.fn(),
    setListener: vi.fn(),
    getTotalTrackInfo: vi.fn(() => tracks),
    setSelectTrack: vi.fn((t: string, i: number) => calls.push(`select ${t} ${i}`)),
  } as unknown as AVPlayApi & { setSelectTrack: ReturnType<typeof vi.fn> };
  (g.window as { webapis?: unknown }).webapis = { avplay: av };
  return { av, calls, prepared: () => ok() };
}
const host = () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 1920, height: 1080 }) }) as unknown as HTMLElement;

// the node test environment has no window: a minimal one
const g = globalThis as unknown as { window?: unknown };
beforeEach(() => { g.window = { innerWidth: 1920, addEventListener: () => undefined, removeEventListener: () => undefined }; });
afterEach(() => { delete g.window; });

describe('AVPlay audio track parsing and choice', () => {
  it('normalises language codes', () => {
    expect(langCode('en')).toBe('eng');
    expect(langCode('JPN')).toBe('jpn');
    expect(langCode('und')).toBe('');
    expect(langCode(undefined)).toBe('');
  });
  it('lists only the audio tracks with language, channels, codec; tolerates broken JSON', () => {
    const t = parseAudioTracks([...TRACKS, { index: 9, type: 'AUDIO', extra_info: 'not json' }]);
    expect(t).toEqual([
      { index: 1, lang: 'eng', channels: 6, codec: 'EAC3' },
      { index: 2, lang: 'jpn', channels: 6, codec: 'EAC3' },
      { index: 3, lang: 'eng', channels: 2, codec: 'AAC' },
      { index: 9, lang: '', channels: 0, codec: '' },
    ]);
    expect(parseAudioTracks(undefined)).toEqual([]);
  });
  it('picks by language, uses the position to separate tracks of one language, and returns null when nothing matches', () => {
    const t = parseAudioTracks(TRACKS);
    expect(pickAvAudio(t, { lang: 'ja' })?.index).toBe(2);
    expect(pickAvAudio(t, { lang: 'en' })?.index).toBe(1); // first English
    expect(pickAvAudio(t, { lang: 'eng', ordinal: 2 })?.index).toBe(3); // the second English one, by position
    expect(pickAvAudio(t, { lang: 'ja', ordinal: 0 })?.index).toBe(2); // position names an English track: the language wins
    expect(pickAvAudio(t, { lang: 'fr' })).toBeNull();
    expect(pickAvAudio(t, { ordinal: 1 })?.index).toBe(2); // no language known: trust the position
  });
});

describe('AvPlayElement audio', () => {
  it('starts on the wanted language after prepare, before play', () => {
    const m = mock();
    const el = new AvPlayElement(host());
    el.preferAudio({ lang: 'ja', ordinal: 1 });
    el.src = 'https://nas/stream.mkv';
    expect(m.calls).toEqual(['open https://nas/stream.mkv']); // nothing selectable before prepare
    m.prepared();
    expect(m.calls).toContain('select AUDIO 2');
    expect(m.av.play).not.toHaveBeenCalled();
  });
  it('switches in place when the file has several audio tracks, and says so', () => {
    const m = mock();
    const el = new AvPlayElement(host());
    el.src = 'https://nas/stream.mkv';
    m.prepared();
    const seen: string[] = [];
    el.addEventListener('audiotrackchange', () => seen.push('change'));
    expect(el.audioTracks().map((t) => t.lang)).toEqual(['eng', 'jpn', 'eng']);
    expect(el.selectAudio({ lang: 'en' })).toBe(true);
    expect(el.selectAudio({ lang: 'en' })).toBe(true); // already there: no second call
    expect(el.selectAudio({ lang: 'ja' })).toBe(true);
    expect(m.calls.filter((c) => c.startsWith('select'))).toEqual(['select AUDIO 1', 'select AUDIO 2']);
    expect(seen).toHaveLength(2);
  });
  it('reports false (caller restarts the stream) for one track, an unknown language, an unprepared stream or an API without setSelectTrack', () => {
    const one = mock([{ index: 0, type: 'VIDEO' }, info(1, 'eng')]);
    const a = new AvPlayElement(host());
    expect(a.selectAudio({ lang: 'en' })).toBe(false); // not prepared
    a.src = 'u';
    one.prepared();
    expect(a.selectAudio({ lang: 'en' })).toBe(false); // a single track
    const m = mock();
    const b = new AvPlayElement(host());
    b.src = 'u';
    m.prepared();
    expect(b.selectAudio({ lang: 'fr' })).toBe(false);
    const n = mock();
    delete (n.av as { setSelectTrack?: unknown }).setSelectTrack;
    const c = new AvPlayElement(host());
    c.src = 'u';
    n.prepared();
    expect(c.selectAudio({ lang: 'ja' })).toBe(false);
  });
  it('survives an AVPlay that throws on setSelectTrack or the track list', () => {
    const m = mock();
    m.av.setSelectTrack.mockImplementation(() => { throw new Error('PLAYER_ERROR_INVALID_STATE'); });
    const el = new AvPlayElement(host());
    el.src = 'u';
    m.prepared();
    expect(el.selectAudio({ lang: 'ja' })).toBe(false);
    (m.av.getTotalTrackInfo as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => { throw new Error('x'); });
    expect(el.audioTracks()).toEqual([]);
  });
});
