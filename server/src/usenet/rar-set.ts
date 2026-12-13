// RAR sets as uploaders post them, read from the NZB alone (file names from the subjects), plus the first-volume signature check.
//
// 13 Dec 2026: The Terror (KaKa), Dementia 13 (KaKa), Night Tide (PHOBOS, 2 copies) and Amelie (MUxHD) were complete, valid RAR4 sets that
// AltMount refused ("RAR signature not found" / "segments cover only 100 MB of N GB"): an old-style `<base>.r00 .. .rNN` set with NO
// `<base>.rar`, and instead one `<Release.Name>.part01.rar` of the same size, which is that missing first volume under another name (its
// first article's yEnc name was `<base>.rar` and it starts with a RAR4 header flagged "first volume"). AltMount groups by name, so it saw two
// archives, neither whole. Renaming that lone part01 back to `<base>.rar` in the NZB the arr is handed puts the set together again.
// Burning (playHD) was the other kind: its part01.rar pointed at unrelated posts, no `Rar!` at all. Only reading the first bytes tells them
// apart, which is what firstVolumeSignature is for.
import { fileNameFromSubject, unxml, type Nzb, type NzbFile } from './nzb';

/**
 * Bumped whenever the app learns to repair a copy shape AltMount refused (1 = the misnamed first RAR volume above, 13 Dec 2026). Verdicts
 * of "this copy cannot be imported" made under an older number get one more chance: the blocklist auditor un-blocklists its
 * unimportable entries once (no search: the next Play fetches through the app's checked pick, which hands over the repaired NZB), and the
 * pre-filter and the release ledger ignore failed imports from before IMPORT_REPAIR_SINCE (triage still checks every copy before a grab).
 */
export const IMPORT_REPAIR_GEN = 4;
/**
 * a failed import before this is no evidence against a copy. Generation 1 (08:23 UTC 13 Dec 2026) repaired only NZBs triage had just
 * downloaded, so a copy with a cached verdict still went to AltMount unrepaired (The Terror, 10:17 UTC); generation 2 repaired at the app's
 * own grab time, but the arrs' own grabs still sent the raw NZB (10:30, 11:15 UTC); generation 3 repairs every upload to AltMount
 * (sab-proxy.ts) once the arrs' download client points at it; generation 4 leaves only the new name in the subject, because AltMount
 * still picked the subject's other text as the file name (13:45 UTC)
 */
export const IMPORT_REPAIR_SINCE = Date.parse('2026-12-13T13:50:00Z');

const OLD_VOL_RX = /^(.*)\.r(\d{2,3})$/i;
const PART_RX = /^(.*)\.part(\d+)\.rar$/i;

export interface RarRename {
  from: string;
  to: string;
}

/**
 * The one file to rename so a split RAR set reads as one archive, or undefined. Only the exact shape above: `.rNN` volumes of one base, no
 * `<base>.rar`, exactly one `.partN.rar` file in the whole NZB and it is part 1, and its size is that of a volume (0.5x to 1.5x the median),
 * so a real second archive (a sample, an extras set) is never pulled in.
 */
export function rarSetRename(nzb: Nzb): RarRename | undefined {
  const files = nzb.files.filter((f) => !f.par2);
  const bases = new Map<string, NzbFile[]>();
  for (const f of files) {
    const m = OLD_VOL_RX.exec(f.name);
    if (!m) continue;
    const k = m[1]!;
    bases.set(k, [...(bases.get(k) ?? []), f]);
  }
  if (bases.size !== 1) return undefined;
  const [base, vols] = [...bases][0]!;
  if (vols.length < 2) return undefined;
  if (files.some((f) => f.name.toLowerCase() === `${base}.rar`.toLowerCase())) return undefined;
  const parts = files.filter((f) => PART_RX.test(f.name));
  if (parts.length !== 1) return undefined;
  const p = parts[0]!;
  if (Number(PART_RX.exec(p.name)![2]) !== 1) return undefined;
  const sizes = vols.map((v) => v.bytes).sort((a, b) => a - b);
  const median = sizes[Math.floor(sizes.length / 2)]!;
  if (!(median > 0 && p.bytes >= median * 0.5 && p.bytes <= median * 1.5)) return undefined;
  return { from: p.name, to: `${base}.rar` };
}

const xmlEsc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

/** the NZB document with that one file's subject renamed (everything else byte for byte the same) */
export function renameInNzbXml(xml: string, r: RarRename): string {
  return xml.replace(/<file\b([^>]*)>/gi, (whole, attrs: string) => {
    const m = /\bsubject=(["'])([\s\S]*?)\1/i.exec(attrs);
    if (!m) return whole;
    const subject = unxml(m[2]!);
    if (fileNameFromSubject(subject) !== r.from) return whole;
    // the whole subject is replaced, not only the name in it: AltMount (evsiu.11 fileinfo.go) scores name candidates and marks a plain
    // lower-case "<base>.rar" as probably obfuscated, so any other text in the subject (13 Dec 2026: "#alt.binaries.x264: The.Terror...KaKa")
    // won and the first volume landed under that name, apart from its .rNN set. With only the quoted name left every candidate agrees
    const yenc = /\byEnc\s*\(\d+\/\d+\)/i.exec(subject)?.[0];
    const next = `"${r.to}"${yenc ? ` ${yenc}` : ''}`;
    return whole.replace(m[0], `subject=${m[1]}${xmlEsc(next)}${m[1]}`);
  });
}

/** the volume an unpacker opens first: `<base>.rar`, else the lowest `.partN.rar`, else `.7z` / `.7z.001`; undefined when names say nothing */
export function firstArchiveVolume(nzb: Nzb): NzbFile | undefined {
  const files = nzb.files.filter((f) => !f.par2 && f.segments.length);
  const parts = files.filter((f) => PART_RX.test(f.name)).sort((a, b) => Number(PART_RX.exec(a.name)![2]) - Number(PART_RX.exec(b.name)![2]));
  if (parts.length) return parts[0];
  const plain = files.filter((f) => /\.rar$/i.test(f.name));
  if (plain.length === 1) return plain[0];
  return files.find((f) => /\.7z(\.0*1)?$/i.test(f.name));
}

const RAR_SIG = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07]);
const SEVENZ_SIG = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);

/** does the first decoded part of a volume carry its archive's signature ('rar' for .rar / .partN.rar, '7z' for .7z) */
export function firstVolumeSignature(name: string, data: Buffer): 'ok' | 'bad' {
  const want = /\.7z(\.\d+)?$/i.test(name) ? SEVENZ_SIG : RAR_SIG;
  return data.length >= want.length && data.subarray(0, want.length).equals(want) ? 'ok' : 'bad';
}
