// The last check before a TV app is published (.github/workflows/android.yml): would every installed copy accept this file as
// its update? Android refuses, or a box silently never sees, an update that breaks any of these, and by then it is on every
// server:
//   - the package id its devices have installed
//   - signed with the evsiu media key (a different or debug key = "App not installed"; every TV would need a reinstall)
//   - a version code above the one already published (they come from the workflow's run number, which starts again at 1 if the
//     workflow file is ever renamed)
//   - installable on the oldest Android that device kind runs, with the processor types its boxes need (the Zidoo's Android is
//     32-bit: an arm64-only build was refused on 19 Dec 2026)
//
//   npx tsx scripts/apk-gate.ts --version <apk>      just its version name
//   npx tsx scripts/apk-gate.ts [--test-key] [--newer-than <dir>] standard=<apk> gecko=<apk> home=<apk>
//     --newer-than  folder with the published APKs (any names; matched by package id)
//     --test-key    a pull request without the signing secrets: any key passes
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readApkMeta, type ApkMeta } from '../clients/server/apk-meta';

/** SHA-256 of the "evsiu media" certificate every installed app is signed with. It can never change. */
export const SIGNER = '1726dbad5922fa4b51d27571d79025c829bd7684dec865ffeb0563c0049c6bc9';

export type Kind = 'standard' | 'gecko' | 'home';
export const RULES: Record<Kind, { pkg: string; maxMinSdk: number; abis: string[]; who: string }> = {
  // no native code of its own: runs on every processor
  standard: { pkg: 'com.evsiu.cinema.tv', maxMinSdk: 25, abis: [], who: 'Fire TV from Fire OS 6 (API 25), Google TV, Shield' },
  gecko: { pkg: 'com.evsiu.cinema.tv', maxMinSdk: 30, abis: ['armeabi-v7a', 'arm64-v8a'], who: 'the Zidoo Z9X 8K (Android 11 = API 30, 32-bit)' },
  home: { pkg: 'com.evsiu.home', maxMinSdk: 30, abis: [], who: 'the Zidoo Z9X 8K (Android 11 = API 30)' },
};

function at(fd: number, pos: number, len: number): Buffer {
  const b = Buffer.alloc(len);
  if (readSync(fd, b, 0, len, pos) !== len) throw new Error('truncated file');
  return b;
}

/** SHA-256 of the first signer's certificate in the APK Signing Block (v2 or v3 scheme); null when there is none */
export function signerOf(path: string): string | null {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const tail = at(fd, Math.max(0, size - 66_000), Math.min(size, 66_000));
    const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (eocd < 0) throw new Error('not a zip');
    const cd = tail.readUInt32LE(eocd + 16);
    if (cd < 32) return null;
    const foot = at(fd, cd - 24, 24);
    if (foot.toString('latin1', 8) !== 'APK Sig Block 42') return null;
    const len = Number(foot.readBigUInt64LE(0));
    const block = at(fd, cd - len, len - 24);
    for (let p = 0; p + 12 <= block.length; ) {
      const l = Number(block.readBigUInt64LE(p));
      const id = block.readUInt32LE(p + 8);
      if (id === 0x7109871a || id === 0xf05368c0) {
        const v = block.subarray(p + 12, p + 8 + l);
        // signers › first signer › signed data › (digests, certificates › first certificate)
        const signed = 8 + 4;
        const certs = signed + 4 + v.readUInt32LE(signed);
        const n = v.readUInt32LE(certs + 4);
        return createHash('sha256').update(v.subarray(certs + 8, certs + 8 + n)).digest('hex');
      }
      p += 8 + l;
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

export interface Facts extends ApkMeta {
  signer: string | null;
  /** lib/<abi> folders */
  abis: string[];
}

/** what is wrong with publishing this APK as `kind`; empty = fine */
export function problems(kind: Kind, a: Facts, o: { published?: number; anyKey?: boolean } = {}): string[] {
  const r = RULES[kind];
  const out: string[] = [];
  if (a.packageName !== r.pkg) out.push(`package ${a.packageName}, installed ones are ${r.pkg}`);
  if (!a.signer) out.push('not signed (no v2/v3 signature)');
  else if (!o.anyKey && a.signer !== SIGNER) out.push(`signed with another key (${a.signer.slice(0, 12)}…, must be ${SIGNER.slice(0, 12)}…): no installed app would accept it`);
  if (a.minSdk != null && a.minSdk > r.maxMinSdk) out.push(`needs Android API ${a.minSdk}, but it must install on ${r.who}`);
  const missing = r.abis.filter((x) => !a.abis.includes(x));
  if (missing.length) out.push(`no ${missing.join(' / ')} code: ${r.who} can't install it`);
  if (o.published != null && a.versionCode < o.published) out.push(`version code ${a.versionCode} is below the published ${o.published}: no installed app would see an update`);
  return out;
}

export function facts(path: string): Facts {
  const names = execFileSync('unzip', ['-Z1', path], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n');
  const abis = [...new Set(names.map((n) => /^lib\/([^/]+)\/.+\.so$/.exec(n)?.[1]).filter((x): x is string => !!x))];
  return { ...readApkMeta(path), signer: signerOf(path), abis };
}

function main(argv: string[]): number {
  if (argv[0] === '--version') {
    console.log(readApkMeta(argv[1]!).versionName);
    return 0;
  }
  const anyKey = argv.includes('--test-key');
  const at = argv.indexOf('--newer-than');
  const dir = at >= 0 ? argv[at + 1] : undefined;
  const published = new Map<string, number>();
  for (const f of dir ? readdirSync(dir) : []) {
    if (!f.endsWith('.apk')) continue;
    const m = readApkMeta(join(dir!, f));
    if (m.packageName) published.set(m.packageName, Math.max(published.get(m.packageName) ?? 0, m.versionCode));
  }
  const files = argv.map((x) => /^(standard|gecko|home)=(.+)$/.exec(x)).filter((m): m is RegExpExecArray => !!m);
  if (!files.length) {
    console.error('usage: apk-gate.ts [--test-key] [--newer-than <dir>] standard=<apk> gecko=<apk> home=<apk>');
    return 2;
  }
  let bad = 0;
  for (const [, k, path] of files) {
    const kind = k as Kind;
    const a = facts(path!);
    // (the same number is fine: a re-run, or the same evsiu Home riding in the next release)
    const p = problems(kind, a, { anyKey, published: published.get(a.packageName ?? '') });
    console.log(`${p.length ? 'FAIL' : 'ok  '} ${kind}: ${a.packageName} ${a.versionName} (${a.versionCode}), API ${a.minSdk}+, ${a.abis.join(' ') || 'no native code'}`);
    for (const x of p) console.log(`::error title=${kind} app::${x}`);
    bad += p.length;
  }
  return bad ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main(process.argv.slice(2));
