// PGS (Blu-ray "pgssub", .sup) subtitles: parser + RLE decoder (and a small encoder used by the tests and the mock
// fixture). Jellyfin 10.11 delivers PGS raw when the profile says `pgssub: External`; the player draws the bitmaps on a
// canvas over the video, so picking a PGS track never forces Jellyfin to burn it in (= re-encode 4K video).
//
// Segment: "PG" | pts u32 (90 kHz) | dts u32 | type u8 | size u16 | payload
//   0x14 PDS palette · 0x15 ODS object (RLE bitmap, may span segments) · 0x16 PCS composition · 0x17 WDS window · 0x80 END

export interface PgsObject {
  x: number;
  y: number;
  width: number;
  height: number;
  /** RGBA, width × height × 4 */
  rgba: Uint8ClampedArray;
}

export interface PgsCue {
  start: number;
  /** end time (s); Infinity until the next display set clears it */
  end: number;
  screenWidth: number;
  screenHeight: number;
  objects: PgsObject[];
}

const SEG = { PDS: 0x14, ODS: 0x15, PCS: 0x16, WDS: 0x17, END: 0x80 } as const;

/** BT.709 YCbCr (limited range) → RGB. */
export function ycbcrToRgb(y: number, cb: number, cr: number): [number, number, number] {
  const Y = (y - 16) * 1.164;
  const r = Y + 1.793 * (cr - 128);
  const g = Y - 0.213 * (cb - 128) - 0.533 * (cr - 128);
  const b = Y + 2.112 * (cb - 128);
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return [c(r), c(g), c(b)];
}

/** Decode PGS RLE into palette indices (row-major). */
export function decodeRle(data: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height);
  let i = 0;
  let x = 0;
  let y = 0;
  const put = (n: number, color: number) => {
    for (let k = 0; k < n && x < width; k++) out[y * width + x++] = color;
  };
  while (i < data.length && y < height) {
    const b = data[i++];
    if (b !== 0) {
      put(1, b);
      continue;
    }
    const f = data[i++] ?? 0;
    if (f === 0) {
      x = 0;
      y++;
      continue;
    }
    const kind = f >> 6;
    const lo = f & 0x3f;
    if (kind === 0) put(lo, 0);
    else if (kind === 1) put((lo << 8) | data[i++], 0);
    else if (kind === 2) put(lo, data[i++]);
    else {
      const n = (lo << 8) | data[i++];
      put(n, data[i++]);
    }
  }
  return out;
}

function unpack(ob: { width: number; height: number; parts: Uint8Array[] }, pal: Uint8ClampedArray): Uint8ClampedArray {
  const rle = new Uint8Array(ob.parts.reduce((a, b) => a + b.length, 0));
  let off = 0;
  for (const part of ob.parts) {
    rle.set(part, off);
    off += part.length;
  }
  const idx = decodeRle(rle, ob.width, ob.height);
  const rgba = new Uint8ClampedArray(ob.width * ob.height * 4);
  for (let k = 0; k < idx.length; k++) rgba.set(pal.subarray(idx[k] * 4, idx[k] * 4 + 4), k * 4);
  return rgba;
}

/** `onClear`: told when the screen is wiped, which a part of a track needs: the line it ends may be in another part */
export function parsePgs(buf: ArrayBuffer | Uint8Array, onClear?: (t: number) => void): PgsCue[] {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
  const cues: PgsCue[] = [];
  const palettes = new Map<number, Uint8ClampedArray>(); // id → 256 × RGBA
  const objects = new Map<number, { width: number; height: number; parts: Uint8Array[] }>();
  let pcs: { pts: number; w: number; h: number; paletteId: number; refs: { id: number; x: number; y: number }[] } | null = null;
  let p = 0;
  while (p + 13 <= u.length) {
    if (u[p] !== 0x50 || u[p + 1] !== 0x47) throw new Error(`Not a PGS stream (byte ${p})`);
    const pts = dv.getUint32(p + 2) / 90_000;
    const type = u[p + 10];
    const size = dv.getUint16(p + 11);
    const d = u.subarray(p + 13, p + 13 + size);
    const dd = new DataView(d.buffer, d.byteOffset, d.byteLength);
    p += 13 + size;
    if (type === SEG.PCS) {
      const n = d[10];
      const refs: { id: number; x: number; y: number }[] = [];
      let o = 11;
      for (let k = 0; k < n; k++) {
        const cropped = (d[o + 3] & 0x40) !== 0;
        refs.push({ id: dd.getUint16(o), x: dd.getUint16(o + 4), y: dd.getUint16(o + 6) });
        o += cropped ? 16 : 8;
      }
      pcs = { pts, w: dd.getUint16(0), h: dd.getUint16(2), paletteId: d[9], refs };
    } else if (type === SEG.PDS) {
      const id = d[0];
      // (a copy: a line already listed keeps the colours it was listed with)
      const pal = new Uint8ClampedArray(256 * 4);
      const was = palettes.get(id);
      if (was) pal.set(was);
      for (let o = 2; o + 5 <= d.length; o += 5) {
        const [r, g, b] = ycbcrToRgb(d[o + 1], d[o + 3], d[o + 2]);
        pal.set([r, g, b, d[o + 4]], d[o] * 4);
      }
      palettes.set(id, pal);
    } else if (type === SEG.ODS) {
      const id = dd.getUint16(0);
      const seq = d[3];
      if (seq & 0x80) objects.set(id, { width: dd.getUint16(7), height: dd.getUint16(9), parts: [d.subarray(11)] });
      else objects.get(id)?.parts.push(d.subarray(4));
    } else if (type === SEG.END && pcs) {
      const prev = cues[cues.length - 1];
      if (prev && prev.end === Infinity) prev.end = pcs.pts;
      if (!pcs.refs.length) onClear?.(pcs.pts);
      else {
        const pal = palettes.get(pcs.paletteId) ?? new Uint8ClampedArray(256 * 4);
        const objs: PgsObject[] = [];
        for (const r of pcs.refs) {
          const ob = objects.get(r.id);
          if (!ob) continue;
          // unpacked when it is drawn, not here: a whole film's bitmaps are gigabytes of pixels
          objs.push({ x: r.x, y: r.y, width: ob.width, height: ob.height, get rgba() { return unpack(ob, pal); } });
        }
        cues.push({ start: pcs.pts, end: Infinity, screenWidth: pcs.w, screenHeight: pcs.h, objects: objs });
      }
      pcs = null;
    }
  }
  return cues;
}

export function activeCue(cues: PgsCue[], t: number): PgsCue | undefined {
  // cues are in time order; a short linear scan from the end is plenty for subtitle counts
  for (let i = cues.length - 1; i >= 0; i--) if (cues[i].start <= t) return t < cues[i].end ? cues[i] : undefined;
  return undefined;
}

// ---------- encoder (tests + mock fixture) ----------

function encodeRle(idx: Uint8Array, width: number, height: number): Uint8Array {
  const out: number[] = [];
  for (let y = 0; y < height; y++) {
    let x = 0;
    while (x < width) {
      const c = idx[y * width + x];
      let n = 1;
      while (x + n < width && idx[y * width + x + n] === c && n < 16383) n++;
      if (c !== 0 && n < 3) for (let k = 0; k < n; k++) out.push(c);
      else if (c === 0) out.push(0, ...(n < 64 ? [n] : [0x40 | (n >> 8), n & 0xff]));
      else out.push(0, ...(n < 64 ? [0x80 | n, c] : [0xc0 | (n >> 8), n & 0xff, c]));
      x += n;
    }
    out.push(0, 0);
  }
  return Uint8Array.from(out);
}

function seg(pts: number, type: number, payload: number[] | Uint8Array): Uint8Array {
  const out = new Uint8Array(13 + payload.length);
  const dv = new DataView(out.buffer);
  out[0] = 0x50;
  out[1] = 0x47;
  dv.setUint32(2, Math.round(pts * 90_000));
  dv.setUint32(6, 0);
  out[10] = type;
  dv.setUint16(11, payload.length);
  out.set(payload, 13);
  return out;
}

const u16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];

/**
 * Minimal PGS writer: each event shows one bitmap (palette indices; palette entries as [Y, Cr, Cb, A]) and the next
 * event (or `clearAt`) clears it.
 */
export function encodePgs(events: { start: number; end: number; x: number; y: number; width: number; height: number; idx: Uint8Array; palette: [number, number, number, number][] }[], screen = { width: 1920, height: 1080 }): Uint8Array {
  const parts: Uint8Array[] = [];
  let comp = 0;
  for (const e of events) {
    const pcs = [...u16(screen.width), ...u16(screen.height), 0x10, ...u16(comp++), 0x80, 0, 0, 1, ...u16(1), 0, 0, ...u16(e.x), ...u16(e.y)];
    parts.push(seg(e.start, SEG.PCS, pcs));
    parts.push(seg(e.start, SEG.WDS, [1, 0, ...u16(e.x), ...u16(e.y), ...u16(e.width), ...u16(e.height)]));
    const pds = [0, 0];
    e.palette.forEach(([Y, Cr, Cb, A], i) => pds.push(i, Y, Cr, Cb, A));
    parts.push(seg(e.start, SEG.PDS, pds));
    const rle = encodeRle(e.idx, e.width, e.height);
    const len = rle.length + 4;
    parts.push(seg(e.start, SEG.ODS, Uint8Array.from([...u16(1), 0, 0xc0, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff, ...u16(e.width), ...u16(e.height), ...rle])));
    parts.push(seg(e.start, SEG.END, []));
    // clear
    parts.push(seg(e.end, SEG.PCS, [...u16(screen.width), ...u16(screen.height), 0x10, ...u16(comp++), 0x00, 0, 0, 0]));
    parts.push(seg(e.end, SEG.WDS, [1, 0, ...u16(e.x), ...u16(e.y), ...u16(e.width), ...u16(e.height)]));
    parts.push(seg(e.end, SEG.END, []));
  }
  const total = parts.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
