// Local NZBs (server/src/pipeline/local-nzb.ts): a release AltMount kept is served back as a standard NZB, no indexer asked.
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { LocalNzb, localNzbConfigFromEnv, safeReleaseName } from '../../server/src/pipeline/local-nzb';
import { parseNzb, toNzbXml } from '../../server/src/usenet/nzb';
import { parseNzbz } from '../../server/src/usenet/nzbz';

// protobuf writer for the .nzbz layout: file{1 subject, 2 poster, 3 date, 4 group, 5 segment{1 id, 2 number, 3 bytes}}
const varint = (n: number): Buffer => { const out: number[] = []; do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 128; out.push(b); } while (n); return Buffer.from(out); };
const str = (f: number, s: string | Buffer) => { const b = Buffer.isBuffer(s) ? s : Buffer.from(s); return Buffer.concat([varint(f * 8 + 2), varint(b.length), b]); };
const num = (f: number, n: number) => Buffer.concat([varint(f * 8), varint(n)]);
const seg = (id: string, n: number, bytes: number) => str(5, Buffer.concat([str(1, id), num(2, n), num(3, bytes)]));
const file = Buffer.concat([str(1, '[1/2] - "abc.mkv" yEnc (1/2)'), str(2, 'poster <p@x>'), num(3, 1796714517), str(4, 'alt.binaries.tv'), seg('a1@x', 1, 700000), seg('a2@x', 2, 500000)]);
const par = Buffer.concat([str(1, '[2/2] - "abc.par2" yEnc (1/1)'), num(3, 1796714517), str(4, 'alt.binaries.tv'), seg('p1@x', 1, 4000)]);
const payload = Buffer.concat([str(1, file), str(1, par)]);
const REL = 'Wildwood.2026.2160p.iT.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-BYNDR';

const zstd = (zlib as unknown as { zstdCompressSync?: (b: Buffer) => Buffer }).zstdCompressSync;

describe('local NZB', () => {
  it('nzbz -> NZB XML keeps every file, group, poster, date and segment, and reads back identically', () => {
    const nzb = parseNzbz(payload);
    expect(nzb.files[0]).toMatchObject({ poster: 'poster <p@x>', date: 1796714517, groups: ['alt.binaries.tv'] });
    const xml = toNzbXml(nzb, { name: REL });
    expect(xml).toContain('<group>alt.binaries.tv</group>');
    expect(xml).toContain('poster="poster &lt;p@x&gt;"');
    expect(xml).toContain(`<meta type="name">${REL}</meta>`);
    const back = parseNzb(xml);
    expect(back.files.map((f) => [f.name, f.segments.map((s) => [s.id, s.number, s.bytes])])).toEqual(nzb.files.map((f) => [f.name, f.segments.map((s) => [s.id, s.number, s.bytes])]));
    expect(back.files[1]!.par2).toBe(true);
  });

  it.runIf(!!zstd)('finds the stored .nzbz by release name and serves it; anything else is null', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lnzb-'));
    mkdirSync(join(dir, 'movies'));
    writeFileSync(join(dir, 'movies', `86-${REL}.nzbz`), zstd!(payload));
    const l = new LocalNzb(localNzbConfigFromEnv({ INTEGRITY_NZB_DIR: dir, ARR_WEBHOOK_TOKEN: 'tok', NAS_IP: '192.168.1.10' }));
    expect(l.enabled).toBe(true);
    expect(await l.urlFor(REL)).toBe(`http://192.168.1.10:8473/api/hooks/nzb/${REL}.nzb?token=tok`);
    expect(await l.xml(REL)).toContain('<segment bytes="700000" number="1">a1@x</segment>');
    expect(await l.urlFor('Other.Movie.2026-GRP')).toBeNull();
    expect(await l.xml('../movies')).toBeNull();
  });

  it('config: needs the token and an address the arrs can reach; LOCAL_NZB=off turns it off', () => {
    expect(localNzbConfigFromEnv({ NAS_IP: '1.2.3.4' }).enabled).toBe(false);
    expect(localNzbConfigFromEnv({ ARR_WEBHOOK_TOKEN: 't' }).enabled).toBe(false);
    expect(localNzbConfigFromEnv({ ARR_WEBHOOK_TOKEN: 't', LOCAL_NZB_URL: 'http://cinema:8080/' })).toMatchObject({ enabled: true, baseUrl: 'http://cinema:8080' });
    expect(localNzbConfigFromEnv({ ARR_WEBHOOK_TOKEN: 't', NAS_IP: '1.2.3.4', LOCAL_NZB: 'off' }).enabled).toBe(false);
  });

  it('release names: one path segment, no traversal or markup', () => {
    expect(safeReleaseName(REL)).toBe(true);
    expect(safeReleaseName('Spider-Man.Brand.New.Day.2026.2160p.UHD.BluRay.TrueHD.Atmos.7.1.DV.HDR10P.x265-TRUNKS.DUAL-AFLA')).toBe(true);
    for (const bad of ['', '..', '../x', 'a/b', 'a\\b', 'a"b', 'a<b']) expect(safeReleaseName(bad)).toBe(false);
  });
});
