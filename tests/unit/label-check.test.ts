// The label check refuses files that aren't what their name promised, and leaves honest old, rare, mono and stereo films alone (made-up films)
import { describe, expect, it, vi } from 'vitest';
import { factsOf, LabelCheck, labelCheckMode, labelMismatch, minutesOf, releaseOf, type FileFacts } from '../../server/src/pipeline/label-check';
import { classifyHealReason } from '../../server/src/pipeline/blocklist-audit';
import type { LibFile } from '../../server/src/pipeline/healer';

const GB = 1e9;
const ff = (width: number, height: number, minutes: number, gb: number, channels = 6, audioTracks = 1): FileFacts => ({ width, height, minutes, sizeBytes: gb * GB, channels, audioTracks });

describe('labelMismatch', () => {
  it.each([
    ['a mono film from 1938 in 4:3', 'Harbour.Fog.1938.1080p.BluRay.FLAC.1.0.x264-GRP', ff(1440, 1080, 71, 6, 1), 1938, 71],
    ['a mono film whose label says nothing about sound', 'Harbour.Fog.1938.1080p.BluRay.x264-GRP', ff(1480, 1080, 71, 6, 1), 1938, 71],
    ['a very early sound film, almost square', 'Night.Ferry.1930.1080p.BluRay.x264.AAC1.0-GRP', ff(1280, 1080, 60, 4, 1), 1930, 60],
    ['a stereo film', 'Glass.Orchard.1983.1080p.WEB-DL.AAC2.0.H.264-GRP', ff(1920, 1036, 98, 4, 2), 1983, 98],
    ['a DVD of a rare film', 'Salt.Road.1971.DVDRip.x264-GRP', ff(720, 416, 92, 1.1, 1), 1971, 92],
    ['a 576p DVD', 'Salt.Road.1971.576p.DVD.x264.DD2.0-GRP', ff(720, 576, 92, 2, 2), 1971, 92],
    ['a very wide 720p film', 'Long.Plain.1962.720p.BluRay.x264-GRP', ff(1280, 464, 180, 4, 2), 1962, 180],
    ['a very wide 4K film', 'Long.Plain.1962.2160p.UHD.BluRay.x265.DTS-HD.MA.5.1-GRP', ff(3840, 1392, 180, 40), 1962, 180],
    ['a 4:3 film in 4K', 'Harbour.Fog.1938.2160p.UHD.BluRay.REMUX.HEVC.FLAC.1.0-GRP', ff(2960, 2160, 71, 38, 1), 1938, 71],
    ['a lean black and white disc copy', 'Harbour.Fog.1938.1080p.BluRay.REMUX.AVC.FLAC.1.0-GRP', ff(1920, 1080, 71, 5, 1), 1938, 71],
    ['a small honest encode', 'Paper.Moths.2011.1080p.WEB.x265.AAC5.1-GRP', ff(1920, 800, 100, 0.9), 2011, 100],
    ['a longer cut', 'Paper.Moths.2011.Extended.1080p.BluRay.x264.DTS-GRP', ff(1920, 800, 190, 14), 2011, 110],
    ['a silent film that survives in a shorter version', 'City.Of.Wires.1926.1080p.BluRay.x264-GRP', ff(1440, 1080, 82, 7, 2), 1926, 150],
    ['5.1 first, the original mono second', 'Harbour.Fog.1938.1080p.BluRay.DTS-HD.MA.5.1.FLAC.1.0-GRP', ff(1440, 1080, 71, 6, 1, 1), 1938, 71],
    ['a stereo first track beside others', 'Glass.Orchard.1983.1080p.BluRay.DTS.5.1-GRP', ff(1920, 1036, 98, 9, 2, 3), 1983, 98],
    ['a film whose name looks like a sound tag', 'Area.5.1.1997.1080p.WEB-DL.AAC2.0-GRP', ff(1920, 1080, 95, 4, 2), 1997, 95],
    ['two sizes named', 'Paper.Moths.2011.2160p.UHD.to.1080p.x265-GRP', ff(1280, 536, 100, 3), 2011, 100],
    ['better than promised', 'Paper.Moths.2011.720p.WEB-DL.AAC2.0-GRP', ff(1920, 1080, 100, 5, 6), 2011, 100],
    ['a film with no listed length', 'Salt.Road.1971.1080p.BluRay.x264-GRP', ff(1440, 1080, 31, 3, 1), 1971, 0],
  ])('leaves alone: %s', (_n, release, facts, year, runtimeMin) => {
    expect(labelMismatch(release, facts, { year, runtimeMin })).toBeNull();
  });

  it.each([
    ['picture', 'Paper.Moths.2011.2160p.WEB-DL.DDP5.1.H.265-GRP', ff(1920, 804, 100, 6)],
    ['picture', 'Paper.Moths.2011.1080p.WEB-DL.DDP5.1.H.264-GRP', ff(1280, 534, 100, 3)],
    ['picture', 'Paper.Moths.2011.720p.WEB-DL.AAC2.0-GRP', ff(720, 304, 100, 1, 2)],
    ['rate', 'Paper.Moths.2011.1080p.BluRay.REMUX.AVC.DTS-HD.MA.5.1-GRP', ff(1920, 804, 100, 1.6)],
    ['rate', 'Paper.Moths.2011.2160p.WEB-DL.DDP5.1-GRP', ff(3840, 1608, 100, 0.6)],
    ['length', 'Paper.Moths.2011.1080p.WEB-DL.DDP5.1-GRP', ff(1920, 804, 9, 0.6)],
    ['sound', 'Paper.Moths.2011.1080p.WEB-DL.DDP5.1.H.264-GRP', ff(1920, 804, 100, 5, 2)],
    ['sound', 'Paper Moths (2011) 1080p BluRay TrueHD 7.1 Atmos', ff(1920, 804, 100, 9, 1)],
  ])('refuses a wrong %s: %s', (kind, release, facts) => {
    const m = labelMismatch(release, facts, { year: 2011, runtimeMin: 100 });
    expect(m?.kind).toBe(kind);
    expect(classifyHealReason(`label: ${m!.reason}`)).toBe('corrupt'); // never counted as a slow read, which would bring it back
  });

  it("can't see a recording saved at the promised size and sound", () => {
    expect(labelMismatch('Paper.Moths.2011.1080p.WEB-DL.DDP5.1.H.264-GRP', ff(1920, 804, 100, 5, 6), { year: 2011, runtimeMin: 100 })).toBeNull();
  });
});

describe('what Radarr knows', () => {
  it('reads its media details', () => {
    expect(minutesOf('1:30:30')).toBe(90.5);
    expect(minutesOf('58:30')).toBe(58.5);
    expect(minutesOf('')).toBeUndefined();
    expect(factsOf({ size: 5, mediaInfo: { resolution: '1920x804', audioChannels: 5.1, audioStreamCount: 2, runTime: '1:40:00' } })).toEqual({ width: 1920, height: 804, channels: 5.1, audioTracks: 2, minutes: 100, sizeBytes: 5 });
    expect(factsOf({ size: 5 })).toBeNull();
  });
  it('names the release only when the newest grab is the one that became this file', () => {
    const ev = [
      { id: 1, movieId: 7, eventType: 'grabbed', downloadId: 'a', sourceTitle: 'A' },
      { id: 2, movieId: 7, eventType: 'downloadFolderImported', downloadId: 'a', data: { fileId: '70' } },
    ];
    expect(releaseOf(ev, 7, 70)).toBe('A');
    expect(releaseOf(ev, 7, 71)).toBeUndefined();
    expect(releaseOf([...ev, { id: 3, movieId: 7, eventType: 'grabbed', downloadId: 'b', sourceTitle: 'B' }], 7, 70)).toBeUndefined();
  });
});

describe('LabelCheck', () => {
  const NOW = Date.parse('2026-12-26T12:00:00Z');
  const file = (fileId: number, x: Partial<LibFile> = {}): LibFile => ({ app: 'radarr', kind: 'radarr', parentId: 7, tmdbId: 700, title: 'Paper Moths', label: 'Paper Moths (2011)', fileId, path: `/m/${fileId}.mkv`, importedAt: NOW - 600_000, episodeIds: [], ...x });
  const mk = (media: Record<string, unknown>, o: { spare?: boolean; mode?: 'on' | 'dry'; grabbed?: boolean; store?: Map<string, string>; release?: string } = {}) => {
    const store = o.store ?? new Map<string, string>();
    const audit = { add: vi.fn() };
    let fileId = 0;
    const fetchImpl = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('/history/movie')
      ? o.grabbed === false ? [] : [{ id: 1, movieId: 7, eventType: 'grabbed', downloadId: 'd', sourceTitle: o.release ?? 'Paper.Moths.2011.1080p.WEB-DL.DDP5.1-GRP' }, { id: 2, movieId: 7, eventType: 'downloadFolderImported', downloadId: 'd', data: { fileId: String(fileId) } }]
      : { id: 7, year: 2011, runtime: 100, movieFile: { id: fileId, size: 5 * GB, mediaInfo: { resolution: '1920x804', audioChannels: 5.1, audioStreamCount: 1, runTime: '1:40:00', ...media } } })));
    const c = new LabelCheck(o.mode ?? 'on', { instances: [{ name: 'radarr', kind: 'radarr', e: { url: 'http://r', apiKey: 'k' } }], fetchImpl: fetchImpl as unknown as typeof fetch, hasSpare: () => o.spare ?? true, isProven: (f) => f.path.includes('proven'), store: { get: (k) => store.get(k), put: (k, v) => void store.set(k, v) }, audit, now: () => NOW });
    return { store, audit, fetchImpl, refuse: (id: number, x?: Partial<LibFile>) => { fileId = id; return c.refuse(file(id, x)); } };
  };

  it('refuses a wrong picture and asks Radarr once per file', async () => {
    const t = mk({ resolution: '1280x534' });
    expect(await t.refuse(1)).toBe('label: label says 1080p, the picture is 1280x534');
    expect(await t.refuse(1)).toContain('1280x534');
    expect(t.fetchImpl).toHaveBeenCalledTimes(2);
  });
  it('an honest file stays', async () => { expect(await mk({}).refuse(1)).toBeNull(); });
  it('stops after three copies of one film, also over a restart', async () => {
    const store = new Map<string, string>();
    for (const id of [1, 2, 3]) expect(await mk({ resolution: '1280x534' }, { store }).refuse(id)).not.toBeNull();
    expect(await mk({ resolution: '1280x534' }, { store }).refuse(4)).toBeNull();
  });
  it('sound: only with another copy at hand, and a second copy that says the same is believed', async () => {
    expect(await mk({ audioChannels: 1 }, { spare: false }).refuse(1)).toBeNull();
    const t = mk({ audioChannels: 1 });
    expect(await t.refuse(1)).toContain('mono');
    expect(await t.refuse(2)).toBeNull();
    expect(t.audit.add).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'label.kept' }));
  });
  it('never judges a file put there by hand, an old one, a proven one, an episode, or one Radarr has not read', async () => {
    const bad = { resolution: '640x272' };
    expect(await mk(bad, { grabbed: false }).refuse(1)).toBeNull();
    expect(await mk(bad).refuse(1, { importedAt: NOW - 2 * 86_400_000 })).toBeNull();
    expect(await mk(bad).refuse(1, { path: '/m/proven.mkv' })).toBeNull();
    expect(await mk(bad).refuse(1, { kind: 'sonarr' })).toBeNull();
    expect(await mk({ resolution: undefined }).refuse(1)).toBeNull();
  });
  it('dry only writes down what it would do', async () => {
    const t = mk({ resolution: '1280x534' }, { mode: 'dry' });
    expect(await t.refuse(1)).toBeNull();
    expect(t.audit.add).toHaveBeenCalledWith(expect.objectContaining({ action: 'label.refused.dry' }));
    expect(t.store.size).toBe(0);
    expect(labelCheckMode({ LABEL_CHECK: 'off' })).toBe('off');
    expect(labelCheckMode({})).toBe('on');
  });
});
