# `integration` is the line of truth; `main` is stale

**Date:** 2026-12-06 · **Status:** in force (cleanup of `main` is Edison's decision)

## In 3 lines
1. `integration` is the branch every release is built from. Since 6 Dec 2026 it holds the live build (0.17.26-zzn, `6e5d330`) plus docs only.
2. `origin/main` (`ae9031a`, 1 Nov 2026) is an old side line: it is not an ancestor of `integration`, and its only unique commit is already on `integration` as `a699272`.
3. Nothing is deleted or rewritten. Whether to retire, reset or keep `main` is Edison's call.

## Evidence (checked 6 Dec 2026)
| Check | Result |
|---|---|
| `git merge-base --is-ancestor origin/main integration` | exit 1 (not an ancestor) |
| `git rev-list --count origin/main ^integration` | 1 commit (`ae9031a` Live TV: Stop recording no longer 404s) |
| `git cherry -v integration origin/main` | `-` : same patch already on `integration` as `a699272` |
| `git rev-list --count integration ^origin/main` | 567 commits |
| `git diff 6e5d330 integration --stat` after merging `origin/rel-zm` | only `.claude/settings.json`, `.gitattributes`, `CLAUDE.md` |

## Rules from now on
- Branch from, merge to and release from `integration`.
- `rel-*` branches are release snapshots; merge them back into `integration` as soon as they ship (zzm/zzn sat only on `rel-zm` for a month).
- Do not push to `main`.

## Edison decides
1. Keep `main` frozen as is (default, no action), or
2. Point the GitHub default branch at `integration` and archive `main` as a tag `archive/main-2026-11-01`, or
3. Reset `main` to `integration` (rewrites a public branch; only with a yes).
