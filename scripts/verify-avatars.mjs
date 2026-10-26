// Checks every avatar in shared/avatar-catalog.json against TMDB (run where the token is: on the NAS, inside the container
// `docker exec evsiu-cinema node scripts/verify-avatars.mjs`, or anywhere with TMDB_READ_TOKEN set).
// Prints the ids whose TMDB title doesn't match the label or that have no poster; fix them in scripts/build-avatar-catalog.mjs.
import { readFileSync } from 'node:fs';
const token = process.env.TMDB_READ_TOKEN || process.env.TMDB_TOKEN;
if (!token) { console.error('set TMDB_READ_TOKEN'); process.exit(2); }
const cat = JSON.parse(readFileSync(new URL('../shared/avatar-catalog.json', import.meta.url), 'utf8'));
const words = (s) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !/^(the|and|part)$/.test(w));
// right film, but TMDB's own (US / shortened) title differs from the label
const SAME = new Set(['a-new-hope', 'nausicaa']);
let bad = 0;
/** the best TMDB search hits for the label, so a wrong id can be fixed from this output alone */
async function suggest(e) {
  const r = await fetch(`https://api.themoviedb.org/3/search/${e.kind}?query=${encodeURIComponent(e.label)}`, { headers: { authorization: `Bearer ${token}` } });
  if (!r.ok) return '';
  const hits = ((await r.json()).results ?? []).slice(0, 3).map((x) => `${x.id} ${x.title ?? x.name} (${(x.release_date ?? x.first_air_date ?? '').slice(0, 4)})`);
  return hits.length ? `\n    try: ${hits.join(' | ')}` : '';
}
for (let i = 0; i < cat.length; i += 8) {
  await Promise.all(cat.slice(i, i + 8).map(async (e) => {
    const r = await fetch(`https://api.themoviedb.org/3/${e.kind}/${e.tmdb}`, { headers: { authorization: `Bearer ${token}` } });
    if (!r.ok) { bad++; return console.log(`${e.id}: TMDB ${r.status}${await suggest(e)}`); }
    const j = await r.json();
    const hay = new Set([j.title, j.name, j.original_title, j.original_name].flatMap((t) => words(t ?? '')));
    const ok = SAME.has(e.id) || words(e.label).length === 0 || words(e.label).some((w) => hay.has(w));
    if (!ok || !j.poster_path) { bad++; console.log(`${e.id}: "${e.label}" vs TMDB "${j.title ?? j.name}"${j.poster_path ? '' : ' (no poster)'}${await suggest(e)}`); }
  }));
}
console.log(bad ? `${bad} to fix` : 'all ' + cat.length + ' avatars match');
