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
const prLine = (p) => `#${p.number} "${p.title}" by ${p.author}${p.base === 'integration' ? '' : ` (into ${p.base})`}`;

async function gh(path) {
  const r = await fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/${path}`, {
    headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: 'application/vnd.github+json' },
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} on ${path}`);
  return r.json();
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

async function ciPassed(sha) {
  const r = await fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/actions/runs?head_sha=${sha}&event=push&per_page=50`, {
    headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: 'application/vnd.github+json' },
  });
  if (!r.ok) return `couldn't read CI (HTTP ${r.status})`;
  const runs = (await r.json()).workflow_runs.filter((w) => w.name === 'CI');
  if (!runs.length) return 'CI has not run on it yet';
  const last = runs.sort((x, y) => Date.parse(y.created_at) - Date.parse(x.created_at))[0];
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
  if (Number(changes) === 0) skip(`nothing changed since ${prev}`);
  const ageDays = prev ? (Date.now() / 1000 - Number(git('log', '-1', '--format=%ct', prev))) / 86400 : Infinity;
  const every = Number(env.RELEASE_EVERY_DAYS || 7);
  if (!manual && ageDays < every) skip(`${prev} is ${ageDays.toFixed(1)} days old (a release goes out every ${every} days; "Run workflow" ships now)`);
  const ci = await ciPassed(head);
  if (ci) skip(`integration ${head.slice(0, 7)}: ${ci} (tried again tomorrow)`);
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
