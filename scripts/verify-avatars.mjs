// Checks every avatar in shared/avatar-catalog.json against TMDB (run where the token is: on the NAS, inside the container
// `docker exec evsiu-cinema node scripts/verify-avatars.mjs`, or anywhere with TMDB_READ_TOKEN set).
// Prints the ids whose TMDB title doesn't match the label or that have no poster; fix them in scripts/build-avatar-catalog.mjs.
import { readFileSync } from 'node:fs';
const token = process.env.TMDB_READ_TOKEN || process.env.TMDB_TOKEN;
if (!token) { console.error('set TMDB_READ_TOKEN'); process.exit(2); }
const cat = JSON.parse(readFileSync(new URL('../shared/avatar-catalog.json', import.meta.url), 'utf8'));
const words = (s) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !/^(the|and|part)$/.test(w));
let bad = 0;
for (let i = 0; i < cat.length; i += 8) {
  await Promise.all(cat.slice(i, i + 8).map(async (e) => {
    const r = await fetch(`https://api.themoviedb.org/3/${e.kind}/${e.tmdb}`, { headers: { authorization: `Bearer ${token}` } });
    if (!r.ok) { bad++; return console.log(`${e.id}: TMDB ${r.status}`); }
    const j = await r.json();
    const hay = new Set([j.title, j.name, j.original_title, j.original_name].flatMap((t) => words(t ?? '')));
    const ok = words(e.label).length === 0 || words(e.label).some((w) => hay.has(w));
    if (!ok || !j.poster_path) { bad++; console.log(`${e.id}: "${e.label}" vs TMDB "${j.title ?? j.name}"${j.poster_path ? '' : ' (no poster)'}`); }
  }));
}
console.log(bad ? `${bad} to fix` : 'all ' + cat.length + ' avatars match');
