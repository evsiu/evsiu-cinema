#!/usr/bin/env node
// The weekly release's decision (.github/workflows/release-weekly.yml). Prints GitHub step outputs: tag=vX.Y.Z (empty =
// no release this time), prev, count, and why in the job summary.
//   cut when: integration changed since the newest v* release, its CI on that commit passed, and the last release is at
//   least RELEASE_EVERY_DAYS (default 7) old. "Run workflow" (workflow_dispatch) skips the age rule: an urgent fix ships now.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const env = process.env;
const say = (m) => { console.error(m); if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, m + '\n'); };
const out = (o) => { for (const [k, v] of Object.entries(o)) console.log(`${k}=${v}`); };

export function newestRelease(tags) {
  const v = tags.filter((t) => /^v\d+\.\d+\.\d+$/.test(t)).map((t) => [t, t.slice(1).split('.').map(Number)]);
  v.sort((a, b) => a[1][0] - b[1][0] || a[1][1] - b[1][1] || a[1][2] - b[1][2]);
  return v.length ? v[v.length - 1][0] : '';
}
export function nextVersion(prev, bump) {
  const [a, b, c] = (prev || 'v0.0.0').slice(1).split('.').map(Number);
  return bump === 'minor' ? `v${a}.${b + 1}.0` : `v${a}.${b}.${c + 1}`;
}

// Approved work must not be left out of a release (15 Dec: a contributor's approved PRs looked "missing"). An open,
// non-draft PR counts as approved when some reviewer's latest review approves it and nobody's latest asks for changes.
export function isApproved(reviews) {
  const last = new Map();
  for (const r of reviews) if (['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)) last.set(r.user?.login, r.state);
  const states = [...last.values()];
  return states.includes('APPROVED') && !states.includes('CHANGES_REQUESTED');
}
// held = approved PRs into integration (they block the release: merge or close them first); elsewhere = approved PRs into
// another branch, which a release never ships (warned, so someone retargets them at integration)
export function pendingApproved(prs, base = 'integration') {
  const held = [], elsewhere = [];
  for (const p of prs) {
    if (p.draft || !p.approved) continue;
    (p.base === base ? held : elsewhere).push(p);
  }
  return { held, elsewhere };
}
/** the checksum of one app in a SHA256SUMS text ("" when it isn't listed) */
export function sumOf(text, name) {
  for (const l of text.split(/\r?\n/)) {
    const m = /^([a-f0-9]{64})\s+\*?(\S+)$/i.exec(l.trim());
    if (m && name.test(m[2])) return m[1].toLowerCase();
  }
  return '';
}
// evsiu Home lives in its own repository but reaches the boxes inside our releases: a newer build of it is a change to ship
async function homeChanged(prev) {
  const text = async (repo, tag, file) => {
    const r = await fetch(`https://github.com/${repo}/releases/download/${tag}/${file}`);
    return r.ok ? r.text() : '';
  };
  const [ours, theirs] = await Promise.all([text(env.GITHUB_REPOSITORY, prev, 'SHA256SUMS-android'), text('evsiu/evsiu-home', 'home-latest', 'SHA256SUMS-home')]);
  const now = sumOf(theirs, /^evsiu-home\.apk$/);
  return !!now && !!ours && now !== sumOf(ours, /^evsiu-home-/);
}

// The TV apps build in their own workflows, which run only when their files change: the newest run on integration must have
// passed, or the release would go out without that app and its devices would stay on the old one.
export const TV_WORKFLOWS = { 'android.yml': 'Android apps (Fire TV, Google TV, Zidoo)', 'tizen-webos.yml': 'Samsung and LG apps' };
export function tvAppsProblem(newest) {
  for (const [wf, who] of Object.entries(TV_WORKFLOWS)) {
    const r = newest[wf];
    if (!r) continue; // never ran on integration: the tag's own run decides
    if (r.status !== 'completed') return `${who}: still building`;
    if (r.conclusion !== 'success' && r.conclusion !== 'skipped') return `${who}: the last build ${r.conclusion}`;
  }
  return '';
}

// A CI run on integration that ran out of time (a slow machine or package mirror, not a failed test) stays "cancelled" until the
// next push, and would hold every release until then. It is started again here, at most twice; a failed test never is, nor a run
// someone stopped by hand.
export const MAX_CI_TRIES = 3;
export function ranOutOfTime(run, jobs) {
  if (run.status !== 'completed' || run.conclusion !== 'cancelled' || run.run_attempt >= MAX_CI_TRIES) return false;
  const bad = jobs.filter((j) => j.conclusion !== 'success' && j.conclusion !== 'skipped');
  return bad.length > 0 && bad.every((j) => j.notes.some((n) => /exceeded the maximum execution time/.test(n)));
}

const prLine = (p) => `#${p.number} "${p.title}" by ${p.author}${p.base === 'integration' ? '' : ` (into ${p.base})`}`;

async function gh(path, method = 'GET') {
  const r = await fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/${path}`, {
    method,
    headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: 'application/vnd.github+json' },
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} on ${path}`);
  return method === 'GET' ? r.json() : null;
}
async function openApprovedPrs() {
  const prs = [];
  for (let page = 1; page <= 5; page++) {
    const batch = await gh(`pulls?state=open&per_page=100&page=${page}`);
    for (const p of batch) {
      const reviews = await gh(`pulls/${p.number}/reviews?per_page=100`);
      prs.push({ number: p.number, title: p.title, author: p.user?.login, base: p.base.ref, draft: p.draft, approved: isApproved(reviews) });
    }
    if (batch.length < 100) break;
  }
  return prs;
}

async function newestCi(sha) {
  const runs = (await gh(`actions/runs?head_sha=${sha}&event=push&per_page=50`)).workflow_runs.filter((w) => w.name === 'CI');
  return runs.sort((x, y) => Date.parse(y.created_at) - Date.parse(x.created_at))[0];
}
/** true = the CI run on this commit had run out of time and is running again now */
async function restartedCi(sha) {
  const run = await newestCi(sha);
  if (run?.conclusion !== 'cancelled') return false;
  const jobs = (await gh(`actions/runs/${run.id}/jobs?per_page=100`)).jobs;
  for (const j of jobs) {
    const bad = j.conclusion !== 'success' && j.conclusion !== 'skipped';
    j.notes = bad ? (await gh(`check-runs/${j.id}/annotations`)).map((a) => a.message) : [];
  }
  if (!ranOutOfTime(run, jobs)) return false;
  await gh(`actions/runs/${run.id}/rerun-failed-jobs`, 'POST');
  return true;
}
async function ciPassed(sha) {
  let last;
  try { last = await newestCi(sha); } catch (e) { return `couldn't read CI (${e.message})`; }
  if (!last) return 'CI has not run on it yet';
  if (last.status !== 'completed') return 'CI is still running on it';
  return last.conclusion === 'success' ? '' : `CI ${last.conclusion} on it`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const head = git('rev-parse', 'HEAD');
  const prev = newestRelease(git('tag', '-l', 'v*').split('\n'));
  // --no-merges: the merge that brings a release's version bump back into integration is not a change to ship
  const changes = prev ? git('rev-list', '--no-merges', '--count', `${prev}..HEAD`) : git('rev-list', '--count', 'HEAD');
  const manual = env.GITHUB_EVENT_NAME === 'workflow_dispatch';
  const skip = (why) => { say(`No release: ${why}.`); out({ tag: '', prev, count: changes }); process.exit(0); };
  const home = prev ? await homeChanged(prev).catch(() => false) : false;
  if (home) say('evsiu Home has a newer build than the last release.');
  if (Number(changes) === 0 && !home) skip(`nothing changed since ${prev}`);
  // looked at every day, also when no release is due: by the day one is, integration's CI has its answer
  try {
    if (await restartedCi(head)) skip(`integration ${head.slice(0, 7)}: its CI had run out of time and was started again`);
  } catch (e) { say(`::warning::couldn't look at or restart integration's CI (${e.message})`); }
  const ageDays = prev ? (Date.now() / 1000 - Number(git('log', '-1', '--format=%ct', prev))) / 86400 : Infinity;
  const every = Number(env.RELEASE_EVERY_DAYS || 7);
  if (!manual && ageDays < every) skip(`${prev} is ${ageDays.toFixed(1)} days old (a release goes out every ${every} days; "Run workflow" ships now)`);
  const ci = await ciPassed(head);
  if (ci) skip(`integration ${head.slice(0, 7)}: ${ci} (tried again tomorrow)`);
  const newest = {};
  for (const wf of Object.keys(TV_WORKFLOWS)) {
    try { newest[wf] = (await gh(`actions/workflows/${wf}/runs?branch=integration&per_page=1`)).workflow_runs[0]; }
    catch (e) { skip(`couldn't read the TV app builds (${e.message}); tried again tomorrow`); }
  }
  const tv = tvAppsProblem(newest);
  if (tv) skip(`${tv} (tried again tomorrow)`);
  let pending;
  try { pending = pendingApproved(await openApprovedPrs()); }
  catch (e) { skip(`couldn't list open pull requests to check for approved work (${e.message}); tried again tomorrow`); }
  for (const p of pending.elsewhere) {
    say(`::warning::Approved ${prLine(p)} targets ${p.base}, not integration, so no release will ship it. Retarget it at integration.`);
  }
  if (pending.held.length && env.SHIP_WITHOUT_APPROVED !== 'true') {
    skip(`approved pull request(s) are not merged yet: ${pending.held.map(prLine).join('; ')}. Merge them (or close them) so `
      + `they ship in this release; "Run workflow" with ship_without_approved=true releases without them`);
  }
  const tag = nextVersion(prev, env.BUMP === 'minor' ? 'minor' : 'patch');
  say(`Releasing ${tag}: ${changes} change(s) since ${prev || 'the start'}, CI green on ${head.slice(0, 7)}.`);
  out({ tag, prev, count: changes });
}
