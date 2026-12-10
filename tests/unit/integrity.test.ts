// Byte-level integrity check (server/src/pipeline/integrity.ts) with its readers: PAR2 (par2.ts), AltMount's .nzbz (nzbz.ts), yEnc decode.
// The damage cases are the two seen on 7 Dec 2026: a cache layer serving "first N KB + the whole article again" (articles fine), and a
// release whose articles themselves carry different bytes than its PAR2 describes.
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { IntegrityVerifier, integrityConfigFromEnv, type IntegrityConfig } from '../../server/src/pipeline/integrity';
import type { LibFile } from '../../server/src/pipeline/healer';
import { parsePar2, sliceMd5 } from '../../server/src/usenet/par2';
import { findNzbz, parseNzbz, parseNzbzPayload } from '../../server/src/usenet/nzbz';
import { decodeYenc, inspectYenc } from '../../server/src/usenet/yenc';
import { yencEncode } from './nntp-fakes';

// ---------- builders ----------
const md5 = (b: Buffer) => createHash('md5').update(b).digest();

function packet(type: string, body: Buffer, setId = Buffer.alloc(16, 7)): Buffer {
  const t = Buffer.alloc(16);
  Buffer.from(type, 'latin1').copy(t);
  const len = 64 + body.length;
  const head = Buffer.alloc(64);
  Buffer.from('PAR2\0PKT', 'latin1').copy(head, 0);
  head.writeBigUInt64LE(BigInt(len), 8);
  setId.copy(head, 32);
  t.copy(head, 48);
  md5(Buffer.concat([head.subarray(32), body])).copy(head, 16);
  return Buffer.concat([head, body]);
}

function par2For(name: string, data: Buffer, sliceSize: number): Buffer {
  const fid = md5(Buffer.from(name)).subarray(0, 16);
  const main = Buffer.alloc(12 + 16);
  main.writeBigUInt64LE(BigInt(sliceSize), 0);
  main.writeUInt32LE(1, 8);
  fid.copy(main, 12);
  const nameB = Buffer.from(name);
  const padded = Buffer.concat([nameB, Buffer.alloc((4 - (nameB.length % 4)) % 4)]);
  const desc = Buffer.alloc(56);
  fid.copy(desc, 0);
  md5(data).copy(desc, 16);
  md5(data.subarray(0, 16384)).copy(desc, 32);
  desc.writeBigUInt64LE(BigInt(data.length), 48);
  const slices: Buffer[] = [];
  for (let o = 0; o < data.length; o += sliceSize) {
    const s = data.subarray(o, o + sliceSize);
    const e = Buffer.alloc(20);
    sliceMd5(s, sliceSize).copy(e, 0);
    slices.push(e);
  }
  return Buffer.concat([
    packet('PAR 2.0\0Main', main),
    packet('PAR 2.0\0FileDesc', Buffer.concat([desc, padded])),
    packet('PAR 2.0\0IFSC', Buffer.concat([fid, ...slices])),
  ]);
}

// protobuf writer for the .nzbz layout
const varint = (n: number): Buffer => {
  const out: number[] = [];
  while (n >= 0x80) { out.push((n % 128) | 0x80); n = Math.floor(n / 128); }
  out.push(n);
  return Buffer.from(out);
};
const field = (f: number, v: Buffer | number): Buffer =>
  typeof v === 'number' ? Buffer.concat([varint(f * 8), varint(v)]) : Buffer.concat([varint(f * 8 + 2), varint(v.length), v]);
function nzbzPayload(files: { subject: string; segs: { id: string; number: number; bytes: number }[] }[]): Buffer {
  return Buffer.concat(files.map((f) => field(1, Buffer.concat([
    field(1, Buffer.from(f.subject)),
    field(2, Buffer.from('poster@example.invalid')),
    field(3, 1_765_000_000),
    field(4, Buffer.from('alt.binaries.test')),
    ...f.segs.map((s) => field(5, Buffer.concat([field(1, Buffer.from(s.id)), field(2, s.number), field(3, s.bytes)]))),
  ]))));
}

const PART = 1000;
const SLICE = 2500;
const NAME = 'Show.S01E01.1080p.WEB-DL.DDP5.1.Atmos.H.264-GRP';

/** a release on a fake mount + its NZB in a fake AltMount store; `served` is what the mount returns, `posted` what Usenet holds */
async function setup(o: { size?: number; served?: (b: Buffer) => Buffer; posted?: (b: Buffer) => Buffer; noPar2?: boolean } = {}) {
  const size = o.size ?? 10_123;
  const original = Buffer.from(Array.from({ length: size }, (_, i) => (i * 31 + 7) % 251));
  const posted = o.posted ? o.posted(Buffer.from(original)) : original;
  const served = o.served ? o.served(Buffer.from(posted)) : posted;
  const root = await mkdtemp(join(tmpdir(), 'integrity-'));
  const mountDir = join(root, 'mount', 'tv', NAME);
  await mkdir(mountDir, { recursive: true });
  const file = join(mountDir, `${NAME}_1.mkv`);
  await writeFile(file, served);
  const articles = new Map<string, Buffer>();
  const mkvSegs = [];
  for (let i = 0, n = 1; i < posted.length; i += PART, n++) {
    const id = `mkv${n}@test.invalid`;
    articles.set(id, yencEncode(posted.subarray(i, i + PART), { name: `${NAME}.mkv`, part: n, total: Math.ceil(posted.length / PART), begin: i + 1 }));
    mkvSegs.push({ id, number: n, bytes: Math.min(PART, posted.length - i) + 40 });
  }
  const par2 = par2For(`${NAME}.mkv`, original, SLICE);
  const parSegs = [];
  for (let i = 0, n = 1; i < par2.length; i += 700, n++) {
    const id = `par${n}@test.invalid`;
    articles.set(id, yencEncode(par2.subarray(i, i + 700), { name: `${NAME}.par2`, part: n, total: Math.ceil(par2.length / 700), begin: i + 1 }));
    parSegs.push({ id, number: n, bytes: 740 });
  }
  const files = [
    ...(o.noPar2 ? [] : [{ subject: `[1/2] "${NAME}.par2" yEnc (1/${parSegs.length})`, segs: parSegs }]),
    { subject: `[2/2] "${NAME}.mkv" yEnc (1/${mkvSegs.length})`, segs: mkvSegs },
  ];
  const nzbDir = join(root, 'nzbs');
  await mkdir(join(nzbDir, 'tv'), { recursive: true });
  const zstd = (zlib as unknown as { zstdCompressSync: (b: Buffer) => Buffer }).zstdCompressSync;
  await writeFile(join(nzbDir, 'tv', `3-${NAME}.nzbz`), zstd(nzbzPayload(files)));
  await writeFile(join(nzbDir, 'tv', `12-Other.Release.nzbz`), zstd(nzbzPayload(files)));
  const body = vi.fn(async (id: string) => (articles.has(id) ? { state: 'present' as const, data: articles.get(id)! } : { state: 'missing' as const }));
  return { file, nzbDir, body, original };
}

const lib = (path: string): LibFile => ({ app: 'sonarr', kind: 'sonarr', parentId: 1, title: 'Show', fileId: 42, path, importedAt: 0, episodeIds: [7], label: 'Show S01E01' });
const cfg = (nzbDir: string, over: Partial<IntegrityConfig> = {}): IntegrityConfig => ({ mode: 'on', nzbDir, mbps: 1e6, delayMs: 0, maxBytes: 1e12, when: 'ready', ...over });

// ---------- readers ----------
describe('PAR2 reader', () => {
  it('reads slice size, the file description and per-slice MD5s; a damaged packet is skipped', () => {
    const data = Buffer.alloc(6000, 3);
    const p = par2For('a.mkv', data, 2500);
    const set = parsePar2(p)!;
    expect(set.sliceSize).toBe(2500);
    expect(set.files).toHaveLength(1);
    expect(set.files[0]).toMatchObject({ name: 'a.mkv', length: 6000 });
    expect(set.files[0].slices).toHaveLength(3);
    expect(set.files[0].slices[2].equals(sliceMd5(data.subarray(5000), 2500))).toBe(true);
    const broken = Buffer.from(p);
    broken[broken.length - 5] ^= 0xff; // inside the IFSC packet
    expect(parsePar2(broken)!.files[0].slices).toEqual([]);
    expect(parsePar2(Buffer.from('not a par2'))).toBeNull();
  });
});

describe('AltMount .nzbz reader', () => {
  it('decodes zstd protobuf into files and ordered segments, skipping unknown fields', () => {
    const payload = nzbzPayload([{ subject: '[1/1] "x.mkv" yEnc (1/2)', segs: [{ id: 'b@x.invalid', number: 2, bytes: 9 }, { id: '<a@x.invalid>', number: 1, bytes: 8 }] }]);
    const nzb = parseNzbzPayload(Buffer.concat([field(9, 5), payload]));
    expect(nzb.files[0]).toMatchObject({ name: 'x.mkv', par2: false, main: true, bytes: 17 });
    expect(nzb.files[0].segments.map((s) => s.id)).toEqual(['a@x.invalid', 'b@x.invalid']);
    const zstd = (zlib as unknown as { zstdCompressSync: (b: Buffer) => Buffer }).zstdCompressSync;
    expect(parseNzbz(zstd(payload)).files).toHaveLength(1);
    expect(() => parseNzbzPayload(Buffer.from([0x0a, 0x50]))).toThrow();
  });
  it('rejects a message-id that could break out of an NNTP command', () => {
    expect(() => parseNzbzPayload(nzbzPayload([{ subject: 's', segs: [{ id: 'a@b.invalid>\r\nQUIT', number: 1, bytes: 1 }] }]))).toThrow(/message-id/);
  });
  it('finds the newest NZB of a release by its folder name', async () => {
    const { nzbDir } = await setup();
    expect(await findNzbz(nzbDir, NAME)).toMatch(/3-Show\.S01E01.*\.nzbz$/);
    expect(await findNzbz(nzbDir, 'Missing.Release')).toBeNull();
  });
});

describe('yEnc decode', () => {
  it('returns the bytes and the part offset; inspectYenc keeps its verdicts', () => {
    const d = Buffer.from([0, 13, 10, 61, 214, 255, 1]);
    const y = decodeYenc(yencEncode(d, { name: 'x', part: 2, total: 3, begin: 1001 }));
    expect(y.ok).toBe(true);
    expect(y.begin).toBe(1000);
    expect(y.data.equals(d)).toBe(true);
    expect(inspectYenc(yencEncode(d, { name: 'x', badCrc: true }))).toMatchObject({ ok: false, reason: 'crc32 mismatch' });
    expect('data' in inspectYenc(yencEncode(d, { name: 'x' }))).toBe(false);
  });
});

// ---------- the verifier ----------
describe('IntegrityVerifier', () => {
  it('a file whose bytes match its PAR2 is ok, and the verdict is remembered', async () => {
    const s = await setup();
    const kv = new Map<string, string>();
    const v = new IntegrityVerifier(cfg(s.nzbDir), { nntp: { body: s.body }, resolve: async () => s.file, store: { kvAll: () => [], kvPut: (_n, k, val) => kv.set(k, val) } });
    const r = await v.verify(lib('/media/tv/Show/S01E01.mkv'));
    expect(r).toMatchObject({ verdict: 'ok', slices: Math.ceil(10_123 / SLICE) });
    // only the PAR2 index was fetched: the file itself is read through the mount
    expect(s.body.mock.calls.every(([id]) => id.startsWith('par'))).toBe(true);
  });

  it('cache damage (first KB of a segment + the whole segment again) → "cache", never healed', async () => {
    const s = await setup({
      served: (b) => {
        // segment 6 (offset 5000) served as its first 300 bytes and then the article from its own start, like nntppool v5.0.0
        const seg = Buffer.from(b.subarray(5000, 6000));
        Buffer.concat([seg.subarray(0, 300), seg]).subarray(0, 1000).copy(b, 5000);
        return b;
      },
    });
    const heal = vi.fn(async () => undefined);
    const audit = { add: vi.fn() };
    const v = new IntegrityVerifier(cfg(s.nzbDir), { nntp: { body: s.body }, resolve: async () => s.file, heal, audit: audit as never });
    const r = await v.verify(lib('/x'));
    expect(r).toMatchObject({ verdict: 'bad', where: 'cache', badSlices: [2] });
    expect(heal).not.toHaveBeenCalled();
  });

  it('articles that differ from the PAR2 (a damaged release) → "source", healed in mode on, not in dry', async () => {
    const damage = (b: Buffer) => { b[7777] ^= 0x55; return b; };
    const s = await setup({ posted: damage });
    const heal = vi.fn(async () => undefined);
    const on = await new IntegrityVerifier(cfg(s.nzbDir), { nntp: { body: s.body }, resolve: async () => s.file, heal }).verify(lib('/x'));
    expect(on).toMatchObject({ verdict: 'bad', where: 'source', badSlices: [3], healed: true });
    expect(heal).toHaveBeenCalledWith(expect.objectContaining({ fileId: 42 }), expect.stringMatching(/1 of 5 slices/));
    heal.mockClear();
    const dry = await new IntegrityVerifier(cfg(s.nzbDir, { mode: 'dry' }), { nntp: { body: s.body }, resolve: async () => s.file, heal }).verify(lib('/x'));
    expect(dry).toMatchObject({ verdict: 'bad', where: 'source' });
    expect(heal).not.toHaveBeenCalled();
  });

  it('skips with a reason when it cannot check: no NZB, no PAR2, not on the mount, too big, no NNTP', async () => {
    const s = await setup({ noPar2: true });
    const base = { nntp: { body: s.body }, resolve: async () => s.file };
    expect(await new IntegrityVerifier(cfg(s.nzbDir), base).verify(lib('/x'))).toEqual({ verdict: 'skip', reason: 'release has no PAR2' });
    expect(await new IntegrityVerifier(cfg(join(s.nzbDir, 'nope')), base).verify(lib('/x'))).toMatchObject({ verdict: 'skip', reason: /no NZB/ });
    expect(await new IntegrityVerifier(cfg(s.nzbDir), { ...base, resolve: async () => null }).verify(lib('/x'))).toMatchObject({ verdict: 'skip', reason: 'not on the mount' });
    expect(await new IntegrityVerifier(cfg(s.nzbDir, { maxBytes: 10 }), base).verify(lib('/x'))).toMatchObject({ verdict: 'skip', reason: /INTEGRITY_MAX_GB/ });
    const off = new IntegrityVerifier(cfg(s.nzbDir), { ...base, nntp: null });
    expect(off.enabled).toBe(false);
  });

  it('pauses reading while a person waits on a Preparing screen', async () => {
    const s = await setup();
    let busy = 3;
    const sleep = vi.fn(async (_ms: number) => undefined);
    const v = new IntegrityVerifier(cfg(s.nzbDir), { nntp: { body: s.body }, resolve: async () => s.file, busy: () => busy-- > 0, sleep });
    expect((await v.verify(lib('/x'))).verdict).toBe('ok');
    expect(sleep).toHaveBeenCalledWith(2000);
    expect(sleep.mock.calls.filter(([ms]) => ms === 2000)).toHaveLength(3);
  });

  it('stops reading once the file leaves the library mid-check (no full read into the cache)', async () => {
    const s = await setup();
    let t = 0;
    let calls = 0;
    const v = new IntegrityVerifier(cfg(s.nzbDir), { nntp: { body: s.body }, resolve: async () => (++calls === 1 ? s.file : null), now: () => (t += 6_000), sleep: async () => undefined });
    expect(await v.verify(lib('/x'))).toEqual({ verdict: 'skip', reason: 'removed during the check' });
    expect(calls).toBe(2);
  });

  it('pauses reading while somebody watches', async () => {
    const s = await setup();
    let watching = 2;
    const sleep = vi.fn(async (_ms: number) => undefined);
    const v = new IntegrityVerifier(cfg(s.nzbDir), { nntp: { body: s.body }, resolve: async () => s.file, streaming: () => watching-- > 0, sleep });
    expect((await v.verify(lib('/x'))).verdict).toBe('ok');
    expect(sleep.mock.calls.filter(([ms]) => ms === 2000)).toHaveLength(2);
  });

  it('schedule() checks each file once, after the delay, and survives a restart through the store', async () => {
    const s = await setup();
    const rows: { key: string; value: string; at: number }[] = [];
    const store = { kvAll: () => rows, kvPut: (_n: string, key: string, value: string) => { rows.push({ key, value, at: 0 }); } };
    let t = 1_000;
    const v = new IntegrityVerifier(cfg(s.nzbDir, { delayMs: 500 }), { nntp: { body: s.body }, resolve: async () => s.file, store, now: () => t, sleep: async (ms) => { t += ms; } });
    v.schedule(lib('/x'));
    v.schedule(lib('/x'));
    await vi.waitFor(() => expect(v.counters.ok).toBe(1));
    expect(v.status()).toMatchObject({ queued: 0, counters: { ok: 1 } });
    const again = new IntegrityVerifier(cfg(s.nzbDir), { nntp: { body: s.body }, resolve: async () => s.file, store });
    again.schedule(lib('/x'));
    expect(again.status().queued).toBe(0);
  });

  it("when='watched': a Ready file waits for its first real play, then is checked once; a restart keeps the wait", async () => {
    const s = await setup();
    const rows = new Map<string, { key: string; value: string; at: number }>();
    const store = {
      kvAll: (ns: string) => [...rows.values()].filter((r) => r.key.startsWith(`${ns}|`)).map((r) => ({ ...r, key: r.key.slice(ns.length + 1) })),
      kvPut: (ns: string, key: string, value: string, at = 0) => void rows.set(`${ns}|${key}`, { key: `${ns}|${key}`, value, at }),
      kvDelete: (ns: string, key: string) => void rows.delete(`${ns}|${key}`),
    };
    const deps = { nntp: { body: s.body }, resolve: async () => s.file, store, now: () => 1_000, sleep: async () => undefined };
    const v = new IntegrityVerifier(cfg(s.nzbDir, { when: 'watched' }), deps);
    v.schedule(lib('/x'));
    await vi.waitFor(() => expect(v.status().waiting).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(v.counters.ok).toBe(0);
    expect(v.status().queued).toBe(0);
    v.watched('/somewhere/else.mkv');
    expect(v.status().waiting).toBe(1);
    // restart before anyone watched: the wait comes back from the store
    const again = new IntegrityVerifier(cfg(s.nzbDir, { when: 'watched' }), deps);
    expect(again.status().waiting).toBe(1);
    again.watched(s.file);
    await vi.waitFor(() => expect(again.counters.ok).toBe(1));
    expect(again.status().waiting).toBe(0);
    expect([...rows.keys()].some((k) => k.startsWith('integrity-wait|'))).toBe(false);
    again.watched(s.file);
    again.schedule(lib('/x'));
    await new Promise((r) => setTimeout(r, 20));
    expect(again.counters.ok).toBe(1);
  });

  it("when='watched': a file nobody plays for 3 days is dropped without a read", async () => {
    const s = await setup();
    let t = 0;
    const v = new IntegrityVerifier(cfg(s.nzbDir, { when: 'watched' }), { nntp: { body: s.body }, resolve: async () => s.file, now: () => t });
    v.schedule(lib('/x'));
    await vi.waitFor(() => expect(v.status().waiting).toBe(1));
    t = 3 * 86_400_000;
    v.watched(s.file);
    expect(v.status()).toMatchObject({ waiting: 0, queued: 0 });
  });

  it('config: on by default, off without an NZB dir or with INTEGRITY=off, dry kept', () => {
    expect(integrityConfigFromEnv({})).toMatchObject({ mode: 'on', nzbDir: '/altmount-nzbs', mbps: 320, delayMs: 20_000, when: 'watched' });
    expect(integrityConfigFromEnv({ INTEGRITY_WHEN: 'ready' }).when).toBe('ready');
    expect(integrityConfigFromEnv({ INTEGRITY: 'off' }).mode).toBe('off');
    expect(integrityConfigFromEnv({ INTEGRITY_NZB_DIR: '' }).mode).toBe('off');
    expect(integrityConfigFromEnv({ INTEGRITY: 'dry', INTEGRITY_MBPS: '2' })).toMatchObject({ mode: 'dry', mbps: 8 });
  });
});
