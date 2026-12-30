// the ffmpeg wrapper Jellyfin runs (deploy/truenas/jellyfin-ffmpeg/ffmpeg): after a jump its pieces must fall where Jellyfin's list says
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const wrapper = resolve(__dirname, '../../deploy/truenas/jellyfin-ffmpeg/ffmpeg');
let dir = '';
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'jf-ffmpeg-'));
  writeFileSync(join(dir, 'real'), '#!/bin/sh\nfor a in "$@"; do printf "%s\\n" "$a"; done\n');
  chmodSync(join(dir, 'real'), 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(args: string[], env: Record<string, string> = {}): string[] {
  return execFileSync('sh', [wrapper, ...args], { env: { ...process.env, EVSIU_FF_REAL: join(dir, 'real'), EVSIU_FF_OFFFILE: join(dir, 'off'), ...env }, encoding: 'utf8' }).trimEnd().split('\n');
}
/** the shape Jellyfin 12 starts a jump with */
const jump = (ss: string | undefined, n: number, codec = 'copy') => [
  '-analyzeduration', '200M', ...(ss ? ['-ss', ss] : []), '-readrate', '10', '-f', 'matroska', '-i', 'file:/media/A Film (2026)/a film.mkv',
  '-map', '0:0', '-map', '-0:s', '-codec:v:0', codec, '-copyts', '-f', 'hls', '-hls_time', '3', '-start_number', String(n), '-y', '/t/x.m3u8',
];
const after = (a: string[], k: string) => a[a.indexOf(k) + 1];

describe('jellyfin ffmpeg wrapper: pieces after a jump', () => {
  it('a jump far past "number x 3 s" ends a piece at every keyframe, as the list does', () => {
    const out = run(jump('00:11:00.201', 172)); // The Odyssey: piece 172 starts at 659.70 s and lasts 1.75 s
    expect(after(out, '-hls_time')).toBe('0.1');
    // everything else is what Jellyfin asked for (plus the start-speed changes)
    expect(after(out, '-ss')).toBe('00:11:00.201');
    expect(after(out, '-start_number')).toBe('172');
    expect(out).toContain('file:/media/A Film (2026)/a film.mkv');
  });
  it('hours count', () => expect(after(run(jump('02:01:26.820', 1847)), '-hls_time')).toBe('0.1'));
  it('exactly one piece length to spare is enough, a little less is not', () => {
    expect(after(run(jump('00:00:33.500', 10)), '-hls_time')).toBe('0.1');
    expect(after(run(jump('00:00:33.400', 10)), '-hls_time')).toBe('3');
  });
  it('files with a keyframe every second keep 3 s pieces', () => expect(after(run(jump('00:44:43.180', 894)), '-hls_time')).toBe('3'));
  it('a play from the start and a converted picture are left alone', () => {
    expect(after(run(jump(undefined, 0)), '-hls_time')).toBe('3');
    expect(after(run(jump('00:11:00.201', 172, 'hevc_qsv')), '-hls_time')).toBe('3');
  });
  it('can be switched off alone, or with the whole wrapper', () => {
    expect(after(run(jump('00:11:00.201', 172), { EVSIU_FF_CUTS: '0' }), '-hls_time')).toBe('3');
    const args = jump('00:11:00.201', 172);
    expect(run(args, { EVSIU_FF_OFF: '1' })).toEqual(args);
  });
});

describe('jellyfin ffmpeg wrapper: the sound it converts', () => {
  const make = (...a: string[]) => ['-i', 'http://tv/1.ts', '-codec:v:0', 'copy', '-codec:a:0', ...a, '-f', 'hls', '-y', '/t/x.m3u8'];
  it('5.1 and standard stereo get the app\'s fold, once', () => {
    const six = run(make('eac3', '-ac', '6', '-ab', '640000'));
    expect(after(six, '-af')).toMatch(/^pan=5\.1\(side\)\|FL=.*,alimiter=/);
    expect(after(six, '-ab')).toBe('640000');
    const two = run(make('libfdk_aac', '-ab', '256000', '-af', 'pan=5.1(side)|c0=c0|c4=0.707*c4,pan=stereo|c0=c0+0.707*c2+0.707*c4|c1=c1+0.707*c2,volume=2'));
    expect(after(two, '-af')).toMatch(/^pan=stereo\|FL=[^,]*,alimiter=[^,]*,volume=2$/);
    expect(two.filter((a) => a === '-af')).toHaveLength(1);
    expect(after(run(make('aac', '-ac', '2', '-af', 'volume=2')), '-af')).toMatch(/^pan=stereo\|FL=[^,]*,alimiter=[^,]*,volume=2$/);
  });
  it('a copy, mono, another stereo choice in Jellyfin\'s settings and the off switches are left alone', () => {
    for (const a of [make('copy'), make('aac', '-ac', '1'), make('aac', '-af', 'pan=stereo|c0=c2+0.30*c0+0.30*c4|c1=c2+0.30*c1+0.30*c5')]) expect(run(a)).toEqual(a);
    const a = make('eac3', '-ac', '6');
    expect(run(a, { EVSIU_FF_FOLD: '0' })).toEqual(a);
    expect(run(a, { EVSIU_FF_OFF: '1' })).toEqual(a);
  });
});

describe('jellyfin ffmpeg wrapper: HDR on a card without OpenCL', () => {
  // what Jellyfin ran for Harry Potter S1 E1 on an AMD card (29 Dec 2026)
  const VF = 'setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc,scale_vaapi=w=1920:h=872:extra_hw_frames=24,hwdownload,format=p010le,hwupload=derive_device=opencl,tonemap_opencl=format=nv12:p=bt709:t=bt709:m=bt709:tonemap=bt2390:peak=100:desat=0,hwdownload,format=nv12,hwupload_vaapi';
  const hdr = ['-init_hw_device', 'opencl=ocl:0.0', '-filter_hw_device', 'ocl', '-hwaccel', 'vaapi', '-hwaccel_output_format', 'vaapi', '-i', 'file:/m/a b.mkv', '-codec:v:0', 'hevc_vaapi', '-vf', VF, '-codec:a:0', 'copy', '-f', 'hls', '-y', '/t/x.m3u8'];
  const card = (o: { opencl: boolean; tonemapx: boolean }) => {
    const f = join(dir, `card-${o.opencl}-${o.tonemapx}`);
    writeFileSync(f, `#!/bin/sh\ncase "$*" in\n*"-init_hw_device opencl"*"-f null"*) exit ${o.opencl ? 0 : 237} ;;\n*tonemapx*"-f null"*) exit ${o.tonemapx ? 0 : 8} ;;\nesac\nfor a in "$@"; do printf "%s\\n" "$a"; done\n`);
    chmodSync(f, 0o755);
    return { EVSIU_FF_REAL: f, EVSIU_FF_OCLFILE: `${f}.ok` };
  };
  it('the colours are done on the processor, everything else stays on the card', () => {
    const out = run(hdr, card({ opencl: false, tonemapx: true }));
    expect(out.join(' ')).not.toMatch(/opencl|ocl/);
    expect(after(out, '-init_hw_device')).toBe('vaapi=evsiuva');
    expect(after(out, '-filter_hw_device')).toBe('evsiuva');
    expect(after(out, '-vf')).toBe('setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc,scale_vaapi=w=1920:h=872:extra_hw_frames=24,hwdownload,format=p010le,tonemapx=tonemap=bt2390:desat=0:peak=100:t=bt709:m=bt709:p=bt709:format=nv12,hwupload_vaapi');
    expect(out).toContain('file:/m/a b.mkv');
    expect(out).toHaveLength(hdr.length);
  });
  it('a card with OpenCL, an ffmpeg without the other filter, and the off switch: as Jellyfin asked', () => {
    const good = card({ opencl: true, tonemapx: true });
    expect(run(hdr, good)).toEqual(hdr);
    expect(run(hdr, good)).toEqual(hdr);
    expect(run(hdr, card({ opencl: false, tonemapx: false }))).toEqual(hdr);
    expect(run(hdr, { ...card({ opencl: false, tonemapx: true }), EVSIU_FF_TONEMAP: '0' })).toEqual(hdr);
  });
  it('an Intel card, whose OpenCL device is made from another one: asked for with that one, and left as Jellyfin asked', () => {
    const f = join(dir, 'card-intel');
    // as the real one: "opencl=ocl@va" is refused unless va was named before it
    writeFileSync(f, '#!/bin/sh\ncase "$*" in\n*"-init_hw_device vaapi=va:"*"-init_hw_device opencl=ocl@va"*"-f null"*) exit 0 ;;\n*"opencl=ocl@va"*"-f null"*) exit 234 ;;\nesac\nfor a in "$@"; do printf "%s\\n" "$a"; done\n');
    chmodSync(f, 0o755);
    const intel = ['-init_hw_device', 'vaapi=va:/dev/dri/renderD128,driver=iHD', '-init_hw_device', 'qsv=qs@va', '-init_hw_device', 'opencl=ocl@va', '-filter_hw_device', 'ocl', ...hdr.slice(4)];
    expect(run(intel, { EVSIU_FF_REAL: f, EVSIU_FF_OCLFILE: `${f}.ok` })).toEqual(intel);
  });
});
