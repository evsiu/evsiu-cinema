# Versions, sub-patches and the GitHub backup

## What counts as what

Version numbers are `MAJOR.MINOR.PATCH` in `package.json`, and every release is a git tag `vMAJOR.MINOR.PATCH`.

| You changed… | It is a | Bump | Example |
|---|---|---|---|
| Something new a person can see or do: a screen, a feature, a new capability (Recently played row, media.evsiu.com, Liquid Glass port) | **new version** | MINOR | 0.12.0 → 0.13.0 |
| A fix, tuning, copy, a test, a refactor, a deploy tweak: nothing new to use (Italian audio fix, pause-loop fix, bigger Back button) | **sub-patch** | PATCH | 0.12.0 → 0.12.1 |
| Saved data or the API changes shape, or the whole app is redesigned | **big version** | MAJOR | 0.x → 1.0.0 |

Rule of thumb: if you would announce it as "now it can…", it is a new version. If you would say "it now works / looks right", it is a sub-patch.

Commit subjects help the tooling guess: `feat: …` → minor, `fix: …` / anything else → patch, `feat!: …` or `BREAKING` in the body → major.
`node scripts/release.mjs suggest` prints the bump the commits since the last tag call for.

## Cutting a release

```
node scripts/release.mjs suggest              # what the commits call for
node scripts/release.mjs minor "Recently played + media.evsiu.com"
node scripts/release.mjs patch "audio track fix"
```

It requires a clean tree, bumps `package.json` / `package-lock.json`, commits `release vX.Y.Z`, tags it (annotated) and pushes the branch and the tag.
The tag push triggers `.github/workflows/release.yml`, which publishes a GitHub Release with the notes (commits since the previous tag).

## The automatic backup

`npm install` runs `scripts/install-hooks.sh`, which sets `core.hooksPath` to `.githooks`:

- `post-commit` pushes the current branch to `origin` in the background after every commit, so every update is on GitHub within seconds. It never blocks or fails a commit; failures are logged to `.git/backup-push.log` and retried on the next commit. Set `EVSIU_NO_BACKUP=1` to skip it (CI skips it automatically).
- `pre-push` also pushes the `v*` tags, so a version is never only local.

On the session side, the stop hook still commits and pushes anything left uncommitted.
