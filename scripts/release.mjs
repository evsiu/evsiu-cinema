#!/usr/bin/env node
// Cut a release and back it up to GitHub:  node scripts/release.mjs <patch|minor|major|suggest> ["note"]
//
//   minor  = a NEW VERSION  (0.12.0 → 0.13.0): something new a person can see or do — a screen, a feature, a new capability
//   patch  = a SUB-PATCH    (0.12.0 → 0.12.1): fixes, tuning, copy, tests, refactors, deploy tweaks — nothing new to use
//   major  = a BREAKING / REDESIGN release (0.x → 1.0.0, 1.x → 2.0.0): saved data or the API changes shape, or a whole-app redesign
//   suggest prints which one the commits since the last tag call for (feat: → minor, fix:/other → patch, "!:" or BREAKING → major)
//
// It bumps package.json + package-lock.json, commits "release vX.Y.Z", tags vX.Y.Z (annotated) and pushes branch + tag.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const sh = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const [, , kind = 'suggest', ...rest] = process.argv;
const note = rest.join(' ');

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const [maj, min, pat] = pkg.version.split('.').map(Number);

function suggest() {
  let last = '';
  try { last = sh('describe', '--tags', '--match', 'v*', '--abbrev=0'); } catch { /* no release yet */ }
  const subjects = sh('log', '--format=%s%n%b', last ? `${last}..HEAD` : 'HEAD').split('\n').filter(Boolean);
  if (subjects.some((s) => /^[a-z]+(\(.+\))?!:|BREAKING/.test(s))) return 'major';
  if (subjects.some((s) => /^feat(\(.+\))?:/i.test(s))) return 'minor';
  return 'patch';
}

if (kind === 'suggest') {
  console.log(`${pkg.version} → ${suggest()}  (see docs/VERSIONING.md)`);
  process.exit(0);
}
if (!['patch', 'minor', 'major'].includes(kind)) {
  console.error('usage: node scripts/release.mjs <patch|minor|major|suggest> ["note"]');
  process.exit(2);
}
if (sh('status', '--porcelain')) {
  console.error('Commit or stash your changes first — a release is a clean commit.');
  process.exit(1);
}
const next = kind === 'major' ? `${maj + 1}.0.0` : kind === 'minor' ? `${maj}.${min + 1}.0` : `${maj}.${min}.${pat + 1}`;
const tag = `v${next}`;
if (sh('tag', '--list', tag)) {
  console.error(`${tag} already exists`);
  process.exit(1);
}
pkg.version = next;
writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
try {
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  lock.version = next;
  if (lock.packages?.['']) lock.packages[''].version = next;
  writeFileSync('package-lock.json', JSON.stringify(lock, null, 2) + '\n');
} catch { /* no lockfile */ }
const msg = `release ${tag}${note ? ` — ${note}` : ''}`;
sh('add', 'package.json', 'package-lock.json');
sh('commit', '-m', msg);
sh('tag', '-a', tag, '-m', msg);
const branch = sh('rev-parse', '--abbrev-ref', 'HEAD');
execFileSync('git', ['push', 'origin', branch, tag], { stdio: 'inherit' });
console.log(`released ${tag} (${kind}) and pushed ${branch} + ${tag} to origin`);
