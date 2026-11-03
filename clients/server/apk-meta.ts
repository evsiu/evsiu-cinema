// What the self-updating Android/Fire TV app needs to know about the APK on the NAS: versionCode, versionName, minSdk,
// package, size and sha256. Read straight out of the APK (a zip whose AndroidManifest.xml is Android binary XML) with
// node:fs + node:zlib only — no aapt, no dependency. Cached by path + mtime + size, so a new CI build dropped into the
// folder is noticed on the next request and an unchanged one is hashed once.
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, openSync, readSync, statSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';

export interface ApkMeta {
  packageName: string | null;
  versionCode: number;
  versionName: string;
  minSdk: number | null;
}

export interface ApkInfo extends ApkMeta {
  size: number;
  sha256: string;
}

// ---------- zip: find one entry via the central directory (reads only the tail + that entry) ----------

function readAt(fd: number, pos: number, len: number): Buffer {
  const buf = Buffer.alloc(len);
  let got = 0;
  while (got < len) {
    const n = readSync(fd, buf, got, len - got, pos + got);
    if (n <= 0) break;
    got += n;
  }
  if (got < len) throw new Error('truncated zip');
  return buf;
}

/** the (uncompressed) bytes of one entry of the zip at `path` */
export function readZipEntry(path: string, entryName: string): Buffer {
  const fd = openSync(path, 'r');
  try {
    const size = statSync(path).size;
    if (size < 22) throw new Error('not a zip');
    const tailLen = Math.min(size, 22 + 0xffff);
    const tail = readAt(fd, size - tailLen, tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error('no end-of-central-directory record');
    const entries = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOff = tail.readUInt32LE(eocd + 16);
    if (cdOff === 0xffffffff || cdOff + cdSize > size) throw new Error('unsupported or corrupt zip directory');
    const cd = readAt(fd, cdOff, cdSize);
    let p = 0;
    for (let n = 0; n < entries && p + 46 <= cd.length; n++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error('corrupt central directory');
      const method = cd.readUInt16LE(p + 10);
      const csize = cd.readUInt32LE(p + 20);
      const usize = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const lho = cd.readUInt32LE(p + 42);
      const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
      if (name === entryName) {
        const lh = readAt(fd, lho, 30);
        if (lh.readUInt32LE(0) !== 0x04034b50) throw new Error('corrupt local header');
        const dataStart = lho + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
        const raw = readAt(fd, dataStart, csize);
        if (method === 0) return raw;
        if (method === 8) {
          const out = inflateRawSync(raw);
          if (out.length !== usize) throw new Error('entry size mismatch');
          return out;
        }
        throw new Error(`unsupported compression method ${method}`);
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
    throw new Error(`${entryName} not found`);
  } finally {
    closeSync(fd);
  }
}

// ---------- Android binary XML (AXML): just enough to read the <manifest> and <uses-sdk> attributes ----------

const RES_STRING_POOL = 0x0001;
const RES_XML_RESOURCE_MAP = 0x0180;
const RES_XML_START_ELEMENT = 0x0102;
const TYPE_STRING = 0x03;
const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;
const ATTR_VERSION_CODE = 0x0101021b;
const ATTR_VERSION_NAME = 0x0101021c;
const ATTR_MIN_SDK = 0x0101020c;
const ATTR_VERSION_CODE_MAJOR = 0x01010576;

function readPool(b: Buffer, at: number): string[] {
  const count = b.readUInt32LE(at + 8);
  const flags = b.readUInt32LE(at + 16);
  const stringsStart = b.readUInt32LE(at + 20);
  const utf8 = (flags & 0x100) !== 0;
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    let p = at + stringsStart + b.readUInt32LE(at + 28 + i * 4);
    if (utf8) {
      // two lengths (chars, bytes), each 1 byte or 2 when the high bit is set
      let l = b.readUInt8(p++);
      if (l & 0x80) l = ((l & 0x7f) << 8) | b.readUInt8(p++);
      let bl = b.readUInt8(p++);
      if (bl & 0x80) bl = ((bl & 0x7f) << 8) | b.readUInt8(p++);
      out.push(b.toString('utf8', p, p + bl));
    } else {
      let l = b.readUInt16LE(p);
      p += 2;
      if (l & 0x8000) {
        l = ((l & 0x7fff) << 16) | b.readUInt16LE(p);
        p += 2;
      }
      out.push(b.toString('utf16le', p, p + l * 2));
    }
  }
  return out;
}

/** versionCode / versionName / minSdk / package from a compiled AndroidManifest.xml */
export function parseManifest(b: Buffer): ApkMeta {
  if (b.length < 8 || b.readUInt16LE(0) !== 0x0003) throw new Error('not Android binary XML');
  let pool: string[] = [];
  let resIds: number[] = [];
  let packageName: string | null = null;
  let versionCode: number | null = null;
  let versionCodeMajor = 0;
  let versionName: string | null = null;
  let minSdk: number | null = null;
  let seenManifest = false;
  let p = b.readUInt16LE(2); // file header size
  while (p + 8 <= b.length) {
    const type = b.readUInt16LE(p);
    const size = b.readUInt32LE(p + 4);
    if (size < 8 || p + size > b.length) throw new Error('corrupt chunk');
    if (type === RES_STRING_POOL) pool = readPool(b, p);
    else if (type === RES_XML_RESOURCE_MAP) for (let q = p + 8; q + 4 <= p + size; q += 4) resIds.push(b.readUInt32LE(q));
    else if (type === RES_XML_START_ELEMENT) {
      const ext = p + 16;
      const elName = pool[b.readInt32LE(ext + 4)];
      const attrStart = b.readUInt16LE(ext + 8);
      const attrSize = b.readUInt16LE(ext + 10);
      const attrCount = b.readUInt16LE(ext + 12);
      const isManifest = elName === 'manifest' && !seenManifest;
      const isSdk = elName === 'uses-sdk';
      if (isManifest) seenManifest = true;
      if (isManifest || isSdk) {
        for (let i = 0; i < attrCount; i++) {
          const a = ext + attrStart + i * attrSize;
          const nameIdx = b.readInt32LE(a + 4);
          const rawIdx = b.readInt32LE(a + 8);
          const dataType = b.readUInt8(a + 15);
          const data = b.readUInt32LE(a + 16);
          const id = resIds[nameIdx] ?? 0;
          const nm = pool[nameIdx];
          const asString = () => (dataType === TYPE_STRING ? pool[rawIdx >= 0 ? rawIdx : data] ?? null : rawIdx >= 0 ? pool[rawIdx] ?? null : null);
          const asInt = () => (dataType === TYPE_INT_DEC || dataType === TYPE_INT_HEX ? data : null);
          if (isManifest) {
            if (nm === 'package' && id === 0) packageName = asString();
            else if (id === ATTR_VERSION_CODE || (id === 0 && nm === 'versionCode')) versionCode = asInt();
            else if (id === ATTR_VERSION_CODE_MAJOR || (id === 0 && nm === 'versionCodeMajor')) versionCodeMajor = asInt() ?? 0;
            else if (id === ATTR_VERSION_NAME || (id === 0 && nm === 'versionName')) versionName = asString();
          } else if (id === ATTR_MIN_SDK || (id === 0 && nm === 'minSdkVersion')) {
            minSdk = asInt();
          }
        }
      }
    }
    p += size;
  }
  if (!seenManifest || versionCode === null) throw new Error('no versionCode in the manifest');
  return { packageName, versionCode: versionCodeMajor * 2 ** 32 + versionCode, versionName: versionName ?? String(versionCode), minSdk };
}

export function readApkMeta(path: string): ApkMeta {
  return parseManifest(readZipEntry(path, 'AndroidManifest.xml'));
}

function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(path)
      .on('data', (d) => h.update(d))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

const cache = new Map<string, { key: string; info: Promise<ApkInfo | null> }>();

/** metadata of the APK at `path`; null when it isn't a readable APK. Cached by mtime + size (and re-checked on every call). */
export function apkInfo(path: string): Promise<ApkInfo | null> {
  let key: string;
  let size: number;
  try {
    const st = statSync(path);
    size = st.size;
    key = `${st.mtimeMs}:${st.size}`;
  } catch {
    cache.delete(path);
    return Promise.resolve(null);
  }
  const hit = cache.get(path);
  if (hit && hit.key === key) return hit.info;
  const info = (async (): Promise<ApkInfo | null> => {
    try {
      const meta = readApkMeta(path);
      return { ...meta, size, sha256: await sha256File(path) };
    } catch {
      return null;
    }
  })();
  cache.set(path, { key, info });
  // a failure is not cached forever: a half-copied file gets a new mtime/size when the copy finishes, but also retry on the next call
  void info.then((r) => {
    if (!r && cache.get(path)?.info === info) cache.delete(path);
  });
  return info;
}
