// The sliced first piece (server/src/playback/firstpiece.ts): the side file of ~1 s fragments is cut into exactly the piece
// Jellyfin's hls muxer makes (same samples, last sample's duration = its packet duration), and goes out fragment by fragment.
import { mkdtempSync, writeFileSync, appendFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PieceCutter, findSide, fragInfo, openSidePiece, pathKey, readSidePiece, withLastDuration } from '../../server/src/playback/firstpiece';

const TS = 16000;
const box = (type: string, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  const h = Buffer.alloc(8);
  h.writeUInt32BE(8 + body.length);
  h.write(type, 4, 'latin1');
  return Buffer.concat([h, body]);
};
const u32 = (...v: number[]) => {
  const b = Buffer.alloc(4 * v.length);
  v.forEach((x, i) => b.writeUInt32BE(x >>> 0, 4 * i));
  return b;
};
const u64 = (v: number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(v));
  return b;
};
const init = () => Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0isom')), box('moov', box('trak', box('mdia', box('mdhd', u32(0, 0, 0, TS, 0, 0)))))]);

interface S {
  dur: number;
  size: number;
  sync: boolean;
  cto?: number;
}
let seq = 0;
/** one moof+mdat; sample bytes are the sample's index (so a test can see which samples went out) */
const frag = (dts: number, samples: S[], firstIdx: number) => {
  const rows = samples.flatMap((s) => [s.dur, s.size, s.sync ? 0x02000000 : 0x01010000, s.cto ?? 0]);
  const trun = (dataOff: number) => box('trun', u32(0x000f01, samples.length, dataOff), u32(...rows));
  const traf = (dataOff: number) => box('traf', box('tfhd', u32(0x020000, 1)), box('tfdt', Buffer.from([1, 0, 0, 0]), u64(dts)), trun(dataOff));
  const moofLen = box('moof', box('mfhd', u32(0, ++seq)), traf(0)).length;
  const moof = box('moof', box('mfhd', u32(0, seq)), traf(moofLen + 8));
  const data = Buffer.concat(samples.map((s, i) => Buffer.alloc(s.size, (firstIdx + i) & 0xff)));
  return Buffer.concat([moof, box('mdat', data)]);
};

/** a stream of 1 s fragments of 24 samples (672/656 alternating like 23.976 fps in 1/16000), keyframe every `gop` fragments */
function sideFile(fragments: number, gop: number) {
  const parts = [init()];
  let dts = 0;
  let idx = 0;
  for (let f = 0; f < fragments; f++) {
    const s: S[] = Array.from({ length: 24 }, (_, k) => ({ dur: (idx + k) % 3 === 0 ? 656 : 672, size: 10 + k, sync: k === 0 && f % gop === 0, cto: 1344 }));
    parts.push(frag(dts, s, idx));
    dts += s.reduce((a, x) => a + x.dur, 0);
    idx += s.length;
  }
  return Buffer.concat(parts);
}

const moofs = (b: Buffer) => {
  const out: Buffer[] = [];
  for (let i = 0; i < b.length; ) {
    const n = b.readUInt32BE(i);
    if (b.toString('latin1', i + 4, i + 8) === 'moof') out.push(b.subarray(i, i + n));
    i += n;
  }
  return out;
};

/** what ffmpeg writes when it closes the file: at the read limit or the film's end */
const closed = () => box('mfra', box('mfro', u32(0, 16)));

describe('PieceCutter', () => {
  it('a 10 s GOP: the whole GOP is the piece, cut before the next keyframe, last sample = the shortest duration', () => {
    const file = sideFile(14, 10);
    const c = new PieceCutter(3);
    const r = c.push(file);
    expect(r.done).toBe(true);
    const got = Buffer.concat(r.out);
    const ms = moofs(got);
    expect(ms).toHaveLength(10);
    const infos = ms.map((m) => fragInfo(Buffer.from(m)));
    expect(infos[0].sync).toBe(true);
    expect(infos.slice(1).every((i) => !i.sync)).toBe(true);
    // the last fragment's last sample now carries 656 (the minimum), not the 672 the distance to the next frame gives
    const last = Buffer.from(ms[9]);
    const li = fragInfo(last);
    expect(last.readUInt32BE(li.lastDurAt!)).toBe(656);
    // nothing of the 11th fragment (sample bytes 240..) went out
    expect(got.includes(Buffer.alloc(10, 240))).toBe(false);
  });

  it('a 1 s GOP: the piece ends at the first keyframe at or after hls_time (3 fragments)', () => {
    const c = new PieceCutter(3);
    const r = c.push(sideFile(8, 1));
    expect(r.done).toBe(true);
    expect(moofs(Buffer.concat(r.out))).toHaveLength(3);
  });

  it('fragments that cannot be the last go out as soon as they are complete; a later one waits for the next moof', () => {
    const file = sideFile(14, 10);
    const c = new PieceCutter(3);
    const first = moofs(file)[0];
    const firstStart = file.indexOf(first);
    const firstEnd = firstStart + first.length + file.readUInt32BE(firstStart + first.length);
    const sent: Buffer[] = [];
    for (let i = 0; i < firstEnd; i += 777) sent.push(...c.push(file.subarray(i, Math.min(firstEnd, i + 777))).out);
    // the whole first fragment, before any later byte arrived
    expect(Buffer.concat(sent).equals(file.subarray(firstStart, firstEnd))).toBe(true);
    // fragments 2..3 (end before 3 s) go out, fragment 4 (ends at 4 s) is held until fragment 5's moof
    const rest = c.push(file.subarray(firstEnd));
    expect(rest.done).toBe(true);
  });

  it('the title ends inside the piece: the closed file sends the held fragment', () => {
    const a = new PieceCutter(3);
    const r = a.push(sideFile(5, 10));
    expect(r.done).toBe(false);
    const e = a.push(closed());
    expect(e.done).toBe(true);
    expect(moofs(Buffer.concat([...r.out, ...e.out]))).toHaveLength(5);
  });

  it('a jump whose list cuts at every keyframe (piece length 0.1 s): one keyframe distance is the piece', () => {
    const c = new PieceCutter(0.1);
    const r = c.push(sideFile(8, 2));
    expect(r.done).toBe(true);
    expect(moofs(Buffer.concat(r.out))).toHaveLength(2);
  });

  it('a keyframe gap longer than the file holds: not the title end, the app falls back to Jellyfin', () => {
    const c = new PieceCutter(3);
    c.push(sideFile(14, 40));
    expect(() => c.push(closed())).toThrow(/read limit/);
  });

  it('a shorter file (-l12 in the name): the limit moves with it', async () => {
    const short = new PieceCutter(3, undefined, 12);
    short.push(sideFile(12, 40));
    expect(() => short.push(closed())).toThrow(/read limit/);
    const title = new PieceCutter(3, undefined, 12);
    title.push(sideFile(8, 40)); // the title ends 8 s in: that is the last piece
    expect(moofs(Buffer.concat(title.push(closed()).out)).length).toBeGreaterThan(0);
    const dir = mkdtempSync(join(tmpdir(), 'side-'));
    const now = Date.now();
    const p = join(dir, `j.evsiu-first-5-${pathKey('/x.mkv')}-h3-l12-t${now}.mp4`);
    writeFileSync(p, 'x');
    expect(await findSide(dir, 5, '/x.mkv', now - 1000)).toEqual({ path: p, hlsTime: 3, limitSec: 12 });
    // a limit not above hls_time can't hold a piece: ignored
    writeFileSync(join(dir, `j.evsiu-first-6-${pathKey('/x.mkv')}-h3-l3-t${now}.mp4`), 'x');
    expect(await findSide(dir, 6, '/x.mkv', now - 1000)).toBeNull();
  });

  it('refuses a piece that does not start on a keyframe, and bytes after the first fragment that are not fragments', () => {
    const file = sideFile(6, 10);
    const ms = moofs(file);
    const second = file.subarray(file.indexOf(ms[1]));
    const c = new PieceCutter(3);
    c.push(init());
    expect(() => c.push(second)).toThrow(/keyframe/);
    const d = new PieceCutter(3);
    d.push(sideFile(1, 10));
    expect(() => d.push(box('free', Buffer.alloc(4)))).toThrow(/unexpected free/);
  });
});

describe('side file lookup and reading', () => {
  it('matches the real path Jellyfin hands ffmpeg (a resolved library symlink) as well as the library path', async () => {
    // 14 Dec live: /media/movies/x.mkv is a symlink into the mount; the side file was named by the mount path, the app looked
    // for the library path and never found it
    const dir = mkdtempSync(join(tmpdir(), 'side-'));
    const lib = '/media/movies/The Odyssey (2026)/The Odyssey (2026) Bluray-2160p.mkv';
    const real = '/mnt/apps/appdata/evsiu-ondemand/mount/movies/The.Odyssey.2026/The.Odyssey.2026.mkv';
    const now = Date.now();
    const p = join(dir, `job.evsiu-first-12-${pathKey(real)}-h3-t${now}.mp4`);
    writeFileSync(p, 'x');
    expect(await findSide(dir, 12, lib, now - 1000)).toBeNull();
    expect(await findSide(dir, 12, [lib, real], now - 1000)).toEqual({ path: p, hlsTime: 3 });
    expect(await findSide(dir, 12, [lib, lib], now - 1000)).toBeNull();
  });

  it('finds the newest side file of this piece and title written after the request, and reads it as ffmpeg writes it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'side-'));
    const file = '/mnt/m/movies/A b\'c/A.mkv';
    const now = Date.now();
    const name = (piece: number, key: string, t: number) => join(dir, `abc${'.evsiu-first-'}${piece}-${key}-h3-t${t}.mp4`);
    writeFileSync(name(100, pathKey(file), now - 60_000), 'old');
    writeFileSync(name(100, pathKey('/other.mkv'), now + 5), 'other title');
    writeFileSync(name(101, pathKey(file), now + 5), 'other piece');
    expect(await findSide(dir, 100, file, now - 1000)).toBeNull();
    const p = name(100, pathKey(file), now + 10);
    const all = sideFile(14, 10);
    writeFileSync(p, all.subarray(0, 5000));
    const side = await findSide(dir, 100, file, now - 1000);
    expect(side).toEqual({ path: p, hlsTime: 3 });
    utimesSync(p, new Date(), new Date());
    const ac = new AbortController();
    const it = readSidePiece(side!, ac.signal, { pollMs: 5 });
    const got: Buffer[] = [];
    const reading = (async () => {
      for await (const b of it) got.push(b);
    })();
    // ffmpeg keeps writing
    for (let i = 5000; i < all.length; i += 3000) {
      await new Promise((r) => setTimeout(r, 2));
      appendFileSync(p, all.subarray(i, i + 3000));
    }
    await reading;
    expect(moofs(Buffer.concat(got))).toHaveLength(10);
  });

  it('an ffmpeg stopped before the piece is complete ends the read with an error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'side-'));
    const p = join(dir, `j.evsiu-first-7-${pathKey('/x.mkv')}-h3-t${Date.now()}.mp4`);
    writeFileSync(p, sideFile(4, 10));
    const side = await findSide(dir, 7, '/x.mkv', 0);
    const run = async () => {
      for await (const _ of readSidePiece(side!, new AbortController().signal, { pollMs: 5, stallMs: 60 })) void _;
    };
    await expect(run()).rejects.toThrow(/stopped growing/);
  });
});

describe('withLastDuration', () => {
  /** a fragment whose samples all share tfhd's default duration (ffmpeg then writes no per-sample durations) */
  const defaultDurFrag = (n: number, dur: number) => {
    const rows = Array.from({ length: n }, (_, k) => [100 + k, k === 0 ? 0x02000000 : 0x01010000, 1344]).flat();
    const trun = (off: number) => box('trun', u32(0x000e01, n, off), u32(...rows));
    const traf = (off: number) => box('traf', box('tfhd', u32(0x020008, 1, dur)), box('tfdt', Buffer.from([1, 0, 0, 0]), u64(5000)), trun(off));
    const len = box('moof', box('mfhd', u32(0, 1)), traf(0)).length;
    const moof = box('moof', box('mfhd', u32(0, 1)), traf(len + 8));
    return moof;
  };
  const offsetOf = (moof: Buffer) => {
    // moof(8) mfhd(16) traf(8) tfhd(20) tfdt(20) trun: size type flags count data_offset
    return moof.readInt32BE(8 + 16 + 8 + 20 + 20 + 16);
  };

  it('rebuilds a default-duration trun with a duration per sample and keeps the data pointing at the same bytes', () => {
    const m = defaultDurFrag(4, 672);
    const out = withLastDuration(m, 656);
    expect(out.length).toBe(m.length + 16);
    expect(out.readUInt32BE(0)).toBe(out.length);
    expect(offsetOf(out)).toBe(out.length + 8);
    expect(offsetOf(m)).toBe(m.length + 8);
    const i = fragInfo(out);
    expect(i.dur).toBe(672 * 3 + 656);
    expect(i.minDur).toBe(656);
    expect(i.sync).toBe(true);
    expect(i.pts).toBe(5000 + 1344);
    expect(i.lastDurAt).not.toBeNull();
    expect(out.readUInt32BE(i.lastDurAt!)).toBe(656);
  });

  it('leaves a fragment alone when the default already matches, and writes in place when durations are per sample', () => {
    const m = defaultDurFrag(3, 656);
    expect(withLastDuration(m, 656)).toBe(m);
    const per = moofs(sideFile(1, 1))[0];
    const out = withLastDuration(Buffer.from(per), 600);
    expect(out.length).toBe(per.length);
    const i = fragInfo(out);
    expect(out.readUInt32BE(i.lastDurAt!)).toBe(600);
  });
});


describe('a jump away and back (the first job stopped half way)', () => {
  it('the read goes on in the new job\'s file from the byte already reached: the piece is whole, nothing twice', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'side-'));
    const key = pathKey('/m/a.mkv');
    const all = sideFile(14, 10);
    const whole = Buffer.concat(new PieceCutter(3).push(all).out);
    const now = Date.now();
    writeFileSync(join(dir, `a.evsiu-first-9-${key}-h3-t${now - 5000}.mp4`), all.subarray(0, Math.round(all.length * 0.4)));
    const got = await openSidePiece({ dir, piece: 9, file: '/m/a.mkv', sinceMs: now - 60_000, until: new AbortController().signal, signal: new AbortController().signal });
    const parts = [got!.first];
    // the new job's file appears later and grows
    const p2 = join(dir, `b.evsiu-first-9-${key}-h3-t${now + 100}.mp4`);
    setTimeout(() => writeFileSync(p2, all.subarray(0, 3000)), 100);
    setTimeout(() => appendFileSync(p2, all.subarray(3000)), 500);
    for await (const b of got!.rest) parts.push(b);
    expect(Buffer.concat(parts).equals(whole)).toBe(true);
  });
});

describe('openSidePiece (the app waits for the side file or Jellyfin, whichever is first)', () => {
  const sideName = (dir: string, file: string) => join(dir, `job.evsiu-first-40-${pathKey(file)}-h3-t${Date.now()}.mp4`);

  it('the side file appears first: the first fragment comes back at once, numbered as the init picture track, the rest follows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'side-'));
    const until = new AbortController();
    const opening = openSidePiece({ dir, piece: 40, file: '/m/a.mkv', sinceMs: Date.now() - 1000, until: until.signal, signal: new AbortController().signal, trackId: 2 });
    await new Promise((r) => setTimeout(r, 60));
    const p = sideName(dir, '/m/a.mkv');
    const all = sideFile(14, 10);
    writeFileSync(p, all.subarray(0, 4000)); // init + part of the first fragment
    setTimeout(() => appendFileSync(p, all.subarray(4000)), 30);
    const got = await opening;
    expect(got).not.toBeNull();
    // Jellyfin answering now changes nothing for a piece already going out
    until.abort();
    const parts = [got!.first];
    for await (const b of got!.rest) parts.push(b);
    const ms = moofs(Buffer.concat(parts));
    expect(ms).toHaveLength(10);
    // tfhd track_ID (moof 8 + mfhd 16 + traf 8 + tfhd header 12)
    for (const m of ms) expect(m.readUInt32BE(8 + 16 + 8 + 12)).toBe(2);
  });

  it('Jellyfin answers first, or the player leaves: null, and nothing is left reading', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'side-'));
    const until = new AbortController();
    const why: string[] = [];
    const opening = openSidePiece({ dir, piece: 40, file: '/m/a.mkv', sinceMs: 0, until: until.signal, signal: new AbortController().signal, why: (r) => why.push(r) });
    setTimeout(() => until.abort(), 50);
    expect(await opening).toBeNull();
    expect(why).toEqual(['jellyfin first (no side file yet)']);

    const gone = new AbortController();
    const p = sideName(dir, '/m/b.mkv');
    const all2 = sideFile(14, 10);
    writeFileSync(p, all2.subarray(0, all2.indexOf(moofs(all2)[0]) + 60)); // the first fragment never completes
    const opening2 = openSidePiece({ dir, piece: 40, file: '/m/b.mkv', sinceMs: 0, until: new AbortController().signal, signal: gone.signal, why: (r) => why.push(r) });
    setTimeout(() => gone.abort(), 80);
    expect(await opening2).toBeNull();
    expect(why[1]).toBe('player gone (side file had no whole fragment yet)');
  });

  it('a side file it does not understand before the first byte: null (the app serves the Jellyfin piece)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'side-'));
    const p = sideName(dir, '/m/c.mkv');
    // starts on a fragment without a keyframe
    const all = sideFile(14, 10);
    const ms = moofs(all);
    const firstMoofAt = all.indexOf(ms[0]);
    const secondMoofAt = all.indexOf(ms[1]);
    writeFileSync(p, Buffer.concat([all.subarray(0, firstMoofAt), all.subarray(secondMoofAt)]));
    const why: string[] = [];
    expect(await openSidePiece({ dir, piece: 40, file: '/m/c.mkv', sinceMs: 0, until: new AbortController().signal, signal: new AbortController().signal, waitMs: 500, why: (r) => why.push(r) })).toBeNull();
    expect(why[0]).toMatch(/^side file not usable: /);
  });
});
