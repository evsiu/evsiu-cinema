// Cross-check: the capability JSON the Android app produces (golden files written from the Kotlin mapper and checked
// by its unit tests) goes through the web app's REAL profile builder and audio picker, unchanged.
//   npx tsx clients/android-tv/scripts/check-caps-profile.ts
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import type { MediaCaps } from '../../../shared/quality/caps';
import { allowedRanges, buildDeviceProfile } from '../../../shared/quality/profile';
import { pickAudioTrack } from '../../../shared/quality/audio';

const dir = fileURLToPath(new URL('../core/src/test/resources/caps/', import.meta.url));
const load = (n: string) => JSON.parse(readFileSync(`${dir}${n}.json`, 'utf8')) as MediaCaps;

// every key of the web type must be present with the right primitive type (catches drift in shared/quality/caps.ts)
const ref: MediaCaps = {
  cls: 'generic',
  video: { h264: true, hevc: true, hevcMain10: true, av1: true, vp9: true, maxWidth: 1, h264Level: 1, hevcLevel: 1 },
  hdr: { hdr10: true, hdr10plus: true, hlg: true, dv: true, dvRequiresFallback: true },
  audio: { aac: true, opus: true, flac: true, ac3: true, eac3: true, eac3Atmos: true, truehd: true, dts: true, maxChannels: 1, ac4: true, lpcm: true, dtsHd: true },
  passthrough: true, losslessBitstream: true, nativeHls: true, containers: [],
};
function sameShape(a: unknown, b: unknown, path: string) {
  if (Array.isArray(b)) return assert.ok(Array.isArray(a), `${path} is an array`);
  if (b && typeof b === 'object') {
    for (const k of Object.keys(b)) sameShape((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`);
    return;
  }
  assert.equal(typeof a, typeof b, `${path} type`);
}

const tracks = [
  { index: 1, codec: 'truehd', profile: 'Dolby TrueHD + Dolby Atmos', channels: 8, language: 'eng', isDefault: true },
  { index: 2, codec: 'eac3', profile: 'Dolby Digital Plus + Dolby Atmos', channels: 6, language: 'eng' },
  { index: 3, codec: 'ac3', channels: 6, language: 'eng' },
];

let n = 0;
for (const name of ['firetv-stick-4k', 'shield', 'cube-1080p-sdr']) {
  const caps = load(name);
  sameShape(caps, ref, name);
  const p = buildDeviceProfile(caps);
  const mkv = p.DirectPlayProfiles.find((d) => d.Container === 'mkv');
  assert.ok(mkv, `${name}: MKV direct play`);
  assert.match(mkv.VideoCodec ?? '', /hevc/, `${name}: HEVC direct`);
  const t = p.TranscodingProfiles[0];
  assert.equal(t.Container, 'mp4', `${name}: fMP4 HLS for transcodes`);
  assert.equal(t.BreakOnNonKeyFrames, false, `${name}: keyframe-aligned segments (ExoPlayer is a native HLS player)`);
  const ranges = allowedRanges(caps);
  const pick = pickAudioTrack(tracks, caps, { languages: ['eng'] });
  if (name === 'firetv-stick-4k') {
    assert.ok(ranges.includes('DOVI') && ranges.includes('HDR10Plus') && ranges.includes('DOVIWithHDR10'), 'stick: DV P5 + HDR10+');
    assert.match(mkv.AudioCodec ?? '', /eac3/);
    assert.doesNotMatch(mkv.AudioCodec ?? '', /truehd|dts/);
    assert.equal(t.AudioCodec.split(',')[0], 'eac3', 'stick: TrueHD/DTS convert to E-AC-3 5.1 (passthrough)');
    assert.equal(pick?.index, 2, 'stick: DD+ Atmos beats converting TrueHD');
  }
  if (name === 'shield') {
    assert.match(mkv.AudioCodec ?? '', /truehd/);
    assert.match(mkv.AudioCodec ?? '', /dts/);
    assert.equal(pick?.index, 1, 'shield: TrueHD Atmos bitstreamed');
  }
  if (name === 'cube-1080p-sdr') {
    // HDR is tone-mapped on the server. SDR has to stand alone: with DOVIWithSDR beside it, Jellyfin copied a Dolby Vision file's HDR10
    // picture to the SDR TV unconverted (see allowedRanges), so the rare DV 8.2 file is converted too
    assert.deepEqual(ranges, ['SDR'], 'SDR panel: the NAS tone-maps HDR');
    assert.ok(p.CodecProfiles.some((c) => c.Codec === 'av1'), 'cube: AV1 hardware');
  }
  n++;
  console.log(`ok ${name}: ${p.Name}, direct ${p.DirectPlayProfiles.map((d) => d.Container).join('/')}, audio ${mkv.AudioCodec}, ranges ${ranges.join('|')}, picks track ${pick?.index}`);
}
console.log(`${n} capability files build valid Jellyfin profiles`);
