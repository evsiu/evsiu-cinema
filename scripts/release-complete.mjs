#!/usr/bin/env node
// Does the newest v* release hold every device's app? (.github/workflows/release-weekly.yml, daily). A missing one = its build
// failed or never started at the tag: the workflow is started again there, and this exits 1 so the run is red (GitHub mails it).
//   node scripts/release-complete.mjs        env: GH_TOKEN, GITHUB_REPOSITORY
import { appendFileSync } from 'node:fs';

/** every device's package on a release, and the workflow that builds it */
export const PACKAGES = [
  { device: 'Fire TV / Google TV / Shield', file: /^evsiu-cinema-androidtv-\d[\w.-]*(?<!-debug)\.apk$/, workflow: 'android.yml' },
  { device: 'Zidoo (evsiu Media)', file: /^evsiu-cinema-androidtv-gecko-[\w.-]+\.apk$/, workflow: 'android.yml' },
  { device: 'Zidoo (evsiu Home)', file: /^evsiu-home-[\w.-]+\.apk$/, workflow: 'android.yml' },
  { device: 'checksums of the Android apps', file: /^SHA256SUMS-android$/, workflow: 'android.yml' },
  { device: 'Samsung TV', file: /\.wgt$/, workflow: 'tizen-webos.yml' },
  { device: 'LG TV', file: /\.ipk$/, workflow: 'tizen-webos.yml' },
  { device: 'checksums of the Samsung and LG apps', file: /^SHA256SUMS-tv$/, workflow: 'tizen-webos.yml' },
];
export const missing = (names) => PACKAGES.filter((p) => !names.some((n) => p.file.test(n)));

/** releases up to 0.18.7 were made before the Zidoo's apps were part of a release */
export const covered = (tag) => {
  const [a, b, c] = tag.slice(1).split('.').map(Number);
  return a > 0 || b > 18 || (b === 18 && c > 7);
};
/** the builds take up to 40 min after the tag */
const SETTLE_MS = 2 * 3600_000;

const env = process.env;
const say = (m) => { console.log(m); if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, m.replace(/^::\w+::/, '') + '\n'); };
async function gh(path, body) {
  const r = await fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: 'application/vnd.github+json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} on ${path}`);
  return r.status === 204 ? null : r.json();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rel = await gh('releases/latest');
  const names = rel.assets.map((a) => a.name);
  const gone = missing(names);
  if (!covered(rel.tag_name)) say(`${rel.tag_name}: from before every device's app was part of a release, not checked.`);
  else if (!gone.length) say(`${rel.tag_name}: every device's app is there (${PACKAGES.length} files).`);
  else if (Date.now() - Date.parse(rel.published_at) < SETTLE_MS) say(`${rel.tag_name} is new, still waiting for: ${gone.map((p) => p.device).join(', ')}.`);
  else {
    for (const p of gone) say(`::error::${rel.tag_name} has no app for ${p.device}`);
    for (const wf of new Set(gone.map((p) => p.workflow))) {
      const runs = (await gh(`actions/workflows/${wf}/runs?branch=${rel.tag_name}&per_page=5`)).workflow_runs;
      if (runs.some((r) => r.status !== 'completed')) { say(`${wf} is running at ${rel.tag_name} now.`); continue; }
      await gh(`actions/workflows/${wf}/dispatches`, { ref: rel.tag_name });
      say(`Started ${wf} again at ${rel.tag_name}.`);
    }
    process.exitCode = 1;
  }
}
