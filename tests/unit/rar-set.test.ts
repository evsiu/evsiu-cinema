import { describe, expect, it } from 'vitest';
import { parseNzb } from '../../server/src/usenet/nzb';
import { firstArchiveVolume, firstVolumeSignature, rarSetRename, renameInNzbXml } from '../../server/src/usenet/rar-set';
import { buildNzb, type SegSpec } from './nntp-fakes';

const nzb = (files: SegSpec[]) => parseNzb(buildNzb('t', files).xml);
const old = (base: string, n: number, segments = 4): SegSpec[] => Array.from({ length: n }, (_, i) => ({ name: `${base}.r${String(i).padStart(2, '0')}`, segments }));

describe('rarSetRename', () => {
  it('renames the lone part01 of an old-style set with no <base>.rar (KaKa, PHOBOS, MUxHD shape)', () => {
    expect(rarSetRename(nzb([{ name: 'The.Terror.1080p-KaKa.part01.rar', segments: 4 }, ...old('kaka-theterror1080p', 6)]))).toEqual({ from: 'The.Terror.1080p-KaKa.part01.rar', to: 'kaka-theterror1080p.rar' });
  });
  it('leaves every other shape alone', () => {
    // the set already has its first volume
    expect(rarSetRename(nzb([{ name: 'x.rar', segments: 4 }, { name: 'y.part01.rar', segments: 4 }, ...old('x', 4)]))).toBeUndefined();
    // a normal partNN set, a normal old-style set
    expect(rarSetRename(nzb(Array.from({ length: 4 }, (_, i) => ({ name: `x.part0${i + 1}.rar`, segments: 4 }))))).toBeUndefined();
    expect(rarSetRename(nzb([{ name: 'x.rar', segments: 4 }, ...old('x', 4)]))).toBeUndefined();
    // the lone part is not part 1, or there are two parts, or two old-style bases
    expect(rarSetRename(nzb([{ name: 'y.part02.rar', segments: 4 }, ...old('x', 4)]))).toBeUndefined();
    expect(rarSetRename(nzb([{ name: 'y.part01.rar', segments: 4 }, { name: 'y.part02.rar', segments: 4 }, ...old('x', 4)]))).toBeUndefined();
    expect(rarSetRename(nzb([{ name: 'y.part01.rar', segments: 4 }, ...old('x', 3), ...old('z', 3)]))).toBeUndefined();
    // the part01 is far smaller than a volume (a sample archive), or there is one volume only
    expect(rarSetRename(nzb([{ name: 'sample.part01.rar', segments: 1 }, ...old('x', 4, 10)]))).toBeUndefined();
    expect(rarSetRename(nzb([{ name: 'y.part01.rar', segments: 4 }, ...old('x', 1)]))).toBeUndefined();
  });
  it('rewrites only that subject; the articles stay the same', () => {
    const b = buildNzb('t', [{ name: 'A&B.part01.rar', segments: 2 }, ...old('ab', 3, 2)]);
    const r = rarSetRename(parseNzb(b.xml))!;
    const out = renameInNzbXml(b.xml, r);
    const p = parseNzb(out);
    expect(p.files.map((f) => f.name)).toEqual(['ab.rar', 'ab.r00', 'ab.r01', 'ab.r02']);
    expect(p.files.flatMap((f) => f.segments.map((s) => s.id))).toEqual(parseNzb(b.xml).files.flatMap((f) => f.segments.map((s) => s.id)));
  });
});

describe('renamed subject', () => {
  it('keeps only the quoted new name and the yEnc part count, so no other text in the subject can name the file (AltMount)', () => {
    const xml = buildNzb('t', [{ name: 'The.Terror.1963.1080p.BluRay.x264-KaKa.part01.rar', segments: 2 }, ...old('kaka-theterror1080p', 3, 2)]).xml
      .replace('subject="[1/1] - &quot;The.Terror', 'subject="#alt.binaries.x264: The.Terror.1963.1080p.BluRay.x264-KaKa [01/72] - &quot;The.Terror');
    const out = renameInNzbXml(xml, rarSetRename(parseNzb(xml))!);
    const f = parseNzb(out).files[0]!;
    expect(f.subject).toBe('"kaka-theterror1080p.rar" yEnc (1/2)');
    expect(f.name).toBe('kaka-theterror1080p.rar');
  });
});

describe('first volume', () => {
  it('picks <base>.rar, the lowest partN, or .7z / .7z.001', () => {
    expect(firstArchiveVolume(nzb([...old('x', 3), { name: 'x.rar', segments: 2 }]))?.name).toBe('x.rar');
    expect(firstArchiveVolume(nzb([{ name: 'x.part10.rar', segments: 2 }, { name: 'x.part02.rar', segments: 2 }, { name: 'x.part01.rar', segments: 2 }]))?.name).toBe('x.part01.rar');
    expect(firstArchiveVolume(nzb([{ name: 'x.7z.002', segments: 2 }, { name: 'x.7z.001', segments: 2 }]))?.name).toBe('x.7z.001');
    expect(firstArchiveVolume(nzb([{ name: 'a8f3c9', segments: 2 }, { name: 'b7e1d0', segments: 2 }]))).toBeUndefined();
  });
  it('checks the signature', () => {
    expect(firstVolumeSignature('x.rar', Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00, 1]))).toBe('ok');
    expect(firstVolumeSignature('x.part01.rar', Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]))).toBe('ok');
    expect(firstVolumeSignature('x.rar', Buffer.from('0123456789'))).toBe('bad');
    expect(firstVolumeSignature('x.7z', Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4]))).toBe('ok');
    expect(firstVolumeSignature('x.7z.001', Buffer.from('Rar!'))).toBe('bad');
  });
});
