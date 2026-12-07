// Audit inventory (docs/notes/audit-2026-12/INVENTORY.md): every source file with its size, area and importers; files nothing
// imports; exported names nothing else mentions; every env var with where it is read and its default.
//   node scripts/inventory.mjs [out=docs/notes/audit-2026-12/INVENTORY.md]
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, relative, dirname, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = process.argv[2] ?? join(root, 'docs/notes/audit-2026-12/INVENTORY.md');
const ROOTS = ['server/src', 'web/src', 'shared', 'clients', 'deploy', 'scripts'];
const SKIP = /(^|\/)(node_modules|build|dist|\.gradle|\.idea|generated|Pods|DerivedData|vendor\/.*\.min\.)/;
const SRC = /\.(ts|tsx|mjs|js|cjs|kt|kts|swift|sh|css|py|yml|yaml|json|html)$/;
const rel = (p) => relative(root, p).split('\\').join('/');

function walk(d, acc = []) {
  if (!existsSync(d)) return acc;
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    const r = rel(p);
    if (SKIP.test(r)) continue;
    const st = statSync(p);
    if (st.isDirectory()) walk(p, acc);
    else if (SRC.test(n) && st.size < 2_000_000) acc.push(p);
  }
  return acc;
}
const files = ROOTS.flatMap((r) => walk(join(root, r)));
const text = new Map(files.map((f) => [f, readFileSync(f, 'utf8')]));
const lines = (f) => text.get(f).split('\n').length;

const AREAS = [
  ['player', /player|audiohls|hls|playback|subtit|trickplay|prestart|warm|heads?\b|smartstart|quality|caps|profile|stream|upnext|resume|progress|ledger/i],
  ['sports', /sport|espn|f1|olymp|cricket|team|league|game|venue|score/i],
  ['live', /live|iptv|epg|guide|channel|scte|adbreak|ad-?frames|break-detect|record/i],
  ['catalog', /catalog|seerr|tmdb|collection|brand|logo|search|findable|row|home|studio|service|holiday|season|netflix|top10|audit|research|triage|blocklist|nntp|proven|arr|radarr|sonarr|prowlarr|altmount|verify|retention|maintainerr/i],
  ['profiles', /profile|avatar|session|auth|kids|user/i],
  ['downloads', /download|offline|_dl|sw\.js/i],
  ['UI shell', /\.css$|app\.tsx|nav|focus|dpad|glass|shell|theme|ui\/|components|pages\//i],
  ['infra', /deploy|docker|compose|config|security|signer|cache|image|metrics|health|log|degraded|build|script|bench|gradle|manifest/i],
];
const areaOf = (r) => (AREAS.find(([, re]) => re.test(r)) ?? ['other'])[0];

// imports (TS/JS only): relative specifiers resolved to files
const jsLike = files.filter((f) => /\.(ts|tsx|mjs|js)$/.test(f));
const importers = new Map(jsLike.map((f) => [f, new Set()]));
const RESOLVE_EXT = ['', '.ts', '.tsx', '.mjs', '.js', '/index.ts', '/index.tsx'];
for (const f of jsLike) {
  for (const m of text.get(f).matchAll(/(?:import|export)[^'"]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)|import\s+['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const spec = m[1] ?? m[2] ?? m[3];
    const base = resolve(dirname(f), spec.replace(/\.js$/, ''));
    for (const e of RESOLVE_EXT) {
      const c = resolve(base + e);
      if (importers.has(c)) {
        importers.get(c).add(f);
        break;
      }
    }
  }
}
// test files count as importers too
const testFiles = walk(join(root, 'tests')).filter((f) => /\.(ts|tsx|mjs)$/.test(f));
const e2e = existsSync(join(root, 'e2e')) ? walk(join(root, 'e2e')) : [];
for (const f of [...testFiles, ...e2e]) {
  const t = readFileSync(f, 'utf8');
  for (const m of t.matchAll(/from\s*['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const base = resolve(dirname(f), (m[1] ?? m[2]).replace(/\.js$/, ''));
    for (const e of RESOLVE_EXT) if (importers.has(resolve(base + e))) {
      importers.get(resolve(base + e)).add(f);
      break;
    }
  }
}

const ENTRY = /(server\/src\/index\.ts|web\/src\/main\.tsx|web\/src\/demo|vite-env\.d\.ts|\.d\.ts$|^scripts\/|^deploy\/|^clients\/(?!server)|sw\.js|worker)/;
const orphans = jsLike.filter((f) => /^(server\/src|web\/src|shared|clients\/server)/.test(rel(f)) && !ENTRY.test(rel(f)) && importers.get(f).size === 0);

// exported names nobody else mentions (candidates only: verify by hand)
const allOther = (f) => [...text.entries()].filter(([g]) => g !== f).map(([, t]) => t).join('\n') + testFiles.map((t) => readFileSync(t, 'utf8')).join('\n');
const big = allOther('');
const unusedExports = [];
for (const f of jsLike.filter((f) => /^(server\/src|web\/src|shared)/.test(rel(f)))) {
  const t = text.get(f);
  for (const m of t.matchAll(/^export\s+(?:async\s+)?(?:function|const|class|let|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm)) {
    const name = m[1];
    const re = new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\b`, 'g');
    const inSelf = (t.match(re) ?? []).length;
    const total = (big.match(re) ?? []).length;
    if (total - inSelf <= 0) unusedExports.push(`${rel(f)}: ${name}${inSelf > 1 ? ' (used inside its own file only)' : ''}`);
  }
}

// env vars
const env = new Map();
for (const f of files.filter((f) => /\.(ts|tsx|mjs|js)$/.test(f) && /^(server\/src|shared|clients\/server|scripts)/.test(rel(f)))) {
  const t = text.get(f);
  const add = (name, line, dflt) => {
    const e = env.get(name) ?? { where: new Set(), defaults: new Set() };
    e.where.add(`${rel(f)}:${line}`);
    if (dflt !== undefined) e.defaults.add(dflt.trim().slice(0, 40));
    env.set(name, e);
  };
  t.split('\n').forEach((l, i) => {
    for (const m of l.matchAll(/(?:process\.)?env\.([A-Z][A-Z0-9_]{2,})(?:\s*\?\?\s*([^,;)]+))?/g)) add(m[1], i + 1, m[2]);
    for (const m of l.matchAll(/env(?:Num|Bool|Str|Int|Flag)?\(\s*(?:process\.env|env|e)\s*,\s*'([A-Z][A-Z0-9_]+)'\s*(?:,\s*([^)]+))?\)/g)) add(m[1], i + 1, m[2]);
    for (const m of l.matchAll(/(?:process\.env|env)\[\s*'([A-Z][A-Z0-9_]+)'\s*\]/g)) add(m[1], i + 1);
  });
}
const compose = existsSync(join(root, 'deploy/compose.yml')) ? readFileSync(join(root, 'deploy/compose.yml'), 'utf8') : '';
const docs = ['README.md', 'ACCESS.md', 'SECURITY.md', 'TESTING.md', 'RAM-CACHE.md', 'MAINTAINERR.md', 'deploy/RUNBOOK.md'].filter((d) => existsSync(join(root, d))).map((d) => readFileSync(join(root, d), 'utf8')).join('\n');

// report
const byRoot = new Map();
for (const f of files) {
  const r = rel(f);
  const top = r.startsWith('clients/') ? r.split('/').slice(0, 2).join('/') : ROOTS.find((x) => r.startsWith(x));
  (byRoot.get(top) ?? byRoot.set(top, []).get(top)).push(f);
}
const L = [];
L.push('# Inventory (generated by `node scripts/inventory.mjs`)', '', `Generated ${new Date().toISOString().slice(0, 10)}. ${files.length} source files, ${files.reduce((a, f) => a + lines(f), 0).toLocaleString('en-US')} lines. Areas are a path/name heuristic; "importers" counts files (tests included) that import the file by a relative path.`, '');
L.push('## Totals by folder and area', '', '| Folder | Files | Lines |', '|---|---:|---:|');
for (const [k, fs] of [...byRoot.entries()].sort()) L.push(`| ${k} | ${fs.length} | ${fs.reduce((a, f) => a + lines(f), 0).toLocaleString('en-US')} |`);
const areaTot = new Map();
for (const f of files) {
  const a = areaOf(rel(f));
  const v = areaTot.get(a) ?? [0, 0];
  areaTot.set(a, [v[0] + 1, v[1] + lines(f)]);
}
L.push('', '| Area | Files | Lines |', '|---|---:|---:|', ...[...areaTot.entries()].sort((a, b) => b[1][1] - a[1][1]).map(([a, [n, l]]) => `| ${a} | ${n} | ${l.toLocaleString('en-US')} |`));
L.push('', `## Files nothing imports (${orphans.length}; candidates, verify by hand before removing)`, '', ...orphans.map((f) => `- \`${rel(f)}\` (${lines(f)} lines)`));
L.push('', `## Exported names nothing else mentions (${unusedExports.length}; candidates)`, '', ...unusedExports.map((x) => `- ${x}`));
L.push('', `## Environment variables (${env.size})`, '', 'Documented = named in deploy/compose.yml or the docs (deploy/.env.example could not be read in this session: NOT verified against it).', '', '| Name | Default(s) in code | Read at | In compose | In docs |', '|---|---|---|:-:|:-:|');
for (const [name, e] of [...env.entries()].sort()) {
  const where = [...e.where];
  L.push(`| \`${name}\` | ${[...e.defaults].map((d) => `\`${d.replace(/\|/g, '\\|')}\``).join(', ') || ''} | ${where.slice(0, 3).join(', ')}${where.length > 3 ? ` +${where.length - 3}` : ''} | ${compose.includes(name) ? 'yes' : ''} | ${docs.includes(name) ? 'yes' : ''} |`);
}
L.push('', '## Every file', '', '| File | Lines | Area | Importers |', '|---|---:|---|---:|');
for (const f of [...files].sort((a, b) => rel(a).localeCompare(rel(b)))) L.push(`| \`${rel(f)}\` | ${lines(f)} | ${areaOf(rel(f))} | ${importers.has(f) ? importers.get(f).size : ''} |`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, L.join('\n') + '\n');
console.log(`inventory: ${files.length} files, ${orphans.length} unimported, ${unusedExports.length} unused exports, ${env.size} env vars -> ${rel(out)}`);
