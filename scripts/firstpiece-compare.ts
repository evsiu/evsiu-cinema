// Offline proof for the jump first piece (server/src/playback/firstpiece.ts): the BFF's piece cut from the wrapper's side
// copy against Jellyfin's own piece of the same job, sample by sample (times, sizes, keyframes) and byte for byte.
// usage: tsx scripts/firstpiece-compare.ts <job dir (job-1.mp4, job<N>.mp4, evsiu-first/)> <N> <input path as the job read it>
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { audioIdsOfInit, stripAudioSegment, trackEdits } from '../server/src/playback/fmp4';
import { findSide, readSidePiece, timescaleOf } from '../server/src/playback/firstpiece';

type B = { type: string; start: number; size: number; hdr: number };
function boxes(b: Buffer, s = 0, e = b.length): B[] {
  const out: B[] = [];
  for (let i = s; i + 8 <= e; ) {
    const size = b.readUInt32BE(i);
    out.push({ type: b.toString('latin1', i + 4, i + 8), start: i, size, hdr: 8 });
    if (size < 8) break;
    i += size;
  }
  return out;
}
function frags(b: Buffer) {
  const top = boxes(b);
  const res: any[] = [];
  const data: Buffer[] = [];
  for (let k = 0; k < top.length; k++) {
    const m = top[k];
    if (m.type !== 'moof') continue;
    const mdat = top[k + 1];
    for (const t of boxes(b, m.start + 8, m.start + m.size).filter((x) => x.type === 'traf')) {
      const kids = boxes(b, t.start + 8, t.start + t.size);
      const tfhd = kids.find((x) => x.type === 'tfhd')!;
      const tfdt = kids.find((x) => x.type === 'tfdt')!;
      const trun = kids.find((x) => x.type === 'trun')!;
      const hf = b.readUInt32BE(tfhd.start + 8) & 0xffffff;
      const tid = b.readUInt32BE(tfhd.start + 12);
      let p = tfhd.start + 16;
      if (hf & 1) p += 8;
      if (hf & 2) p += 4;
      const defDur = hf & 8 ? b.readUInt32BE(p) : undefined; if (hf & 8) p += 4;
      const defSize = hf & 0x10 ? b.readUInt32BE(p) : undefined; if (hf & 0x10) p += 4;
      const defFlags = hf & 0x20 ? b.readUInt32BE(p) : undefined;
      const v = b[tfdt.start + 8];
      const bmdt = v === 1 ? Number(b.readBigUInt64BE(tfdt.start + 12)) : b.readUInt32BE(tfdt.start + 12);
      const tf = b.readUInt32BE(trun.start + 8) & 0xffffff;
      const tv = b[trun.start + 8];
      const n = b.readUInt32BE(trun.start + 12);
      let q = trun.start + 16;
      const dataOff = tf & 1 ? b.readInt32BE(q) : 0; if (tf & 1) q += 4;
      const firstFlags = tf & 4 ? b.readUInt32BE(q) : undefined; if (tf & 4) q += 4;
      const s: any[] = [];
      let off = m.start + dataOff;
      for (let i = 0; i < n; i++) {
        const dur = tf & 0x100 ? b.readUInt32BE(q) : defDur; if (tf & 0x100) q += 4;
        const size = tf & 0x200 ? b.readUInt32BE(q) : defSize!; if (tf & 0x200) q += 4;
        const flags = tf & 0x400 ? b.readUInt32BE(q) : i === 0 && firstFlags !== undefined ? firstFlags : defFlags; if (tf & 0x400) q += 4;
        const cto = tf & 0x800 ? (tv ? b.readInt32BE(q) : b.readUInt32BE(q)) : 0; if (tf & 0x800) q += 4;
        s.push({ dur, size, sync: !((flags ?? 0) & 0x10000), cto });
        data.push(b.subarray(off, off + size));
        off += size;
      }
      res.push({ tid, bmdt, n, hf: hf.toString(16), tf: tf.toString(16), tv, s });
    }
  }
  return { res, data: Buffer.concat(data) };
}
async function main() {
  const [dir, piece] = [process.argv[2], Number(process.argv[3])];
  const files = readdirSync(dir);
  const job = files.find((f) => f.endsWith('-1.mp4'))!.replace('-1.mp4', '');
  const init = readFileSync(join(dir, `${job}-1.mp4`));
  const edits = trackEdits(init)!;
  const vid = edits.find((e) => e.handler === 'vide')!.id;
  const audio = audioIdsOfInit(init)!;
  const jf = stripAudioSegment(readFileSync(join(dir, `${job}${piece}.mp4`)), audio)!;
  const side = await findSide(join(dir, 'evsiu-first'), piece, process.argv[4], 0);
  if (!side) throw new Error('no side');
  const head = readFileSync(side.path);
  const mv = boxes(head).find((x) => x.type === 'moov');
  console.log('side file', side.path.split('/').pop(), 'side timescale', mv ? timescaleOf(head.subarray(mv.start, mv.start + mv.size)) : null);
  const parts: Buffer[] = [];
  for await (const x of readSidePiece(side, new AbortController().signal, { trackId: vid })) parts.push(x);
  const sp = Buffer.concat(parts);
  const A = frags(jf), S = frags(sp);
  const sum = (r: any[]) => r.map((f) => ({ tid: f.tid, bmdt: f.bmdt, n: f.n, durs: [...new Set(f.s.map((x: any) => x.dur))].join('/'), tf: f.tf, tv: f.tv, hf: f.hf, c0: f.s[0].cto }));
  console.log('edits', JSON.stringify(edits), 'vid', vid, 'audio', [...audio]);
  console.log('JF  ', JSON.stringify(sum(A.res)));
  console.log('SIDE', JSON.stringify(sum(S.res)));
  const flat = (r: any[]) => r.flatMap((f) => { let t = f.bmdt; return f.s.map((x: any) => { const o = { dts: t, pts: t + x.cto, dur: x.dur, size: x.size, sync: x.sync }; t += x.dur; return o; }); });
  const a = flat(A.res), s = flat(S.res);
  let diff = 0;
  for (let i = 0; i < Math.max(a.length, s.length); i++) {
    const x = a[i], y = s[i];
    if (!x || !y || x.dts !== y.dts || x.pts !== y.pts || x.dur !== y.dur || x.size !== y.size || x.sync !== y.sync) { if (diff++ < 5) console.log('sample', i, JSON.stringify(x), JSON.stringify(y)); }
  }
  console.log(`samples jf ${a.length} side ${s.length}, timing diffs ${diff}, data equal ${A.data.equals(S.data)}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
