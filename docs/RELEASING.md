# Releasing: how a change reaches every install

```
merge to integration ──► CI tests ──► Edison's NAS (as today)
        │
  npm run release ──► tag vX.Y.Z ──► GitHub Release (notes)
                               ├──► app image ghcr.io/evsiu/evsiu-cinema:X.Y.Z, signed (Sigstore)
                               └──► Fire TV / Android TV APK + SHA256SUMS on the release
                                          │
              every home install (deploy/home) ◄── updater: nightly, verify, install, health check, roll back
```

## Cut a release

```bash
npm run release suggest      # what the commits since the last tag call for
npm run release minor        # something new to see or do   (patch = fixes only)
```

That bumps the version, commits, tags `vX.Y.Z` and pushes. Nothing else to do: the workflows build, sign and publish.
A Claude thread can do this for you after merging ("cut a release").

Only tags reach friends. Merges to `integration` without a tag never do.

## What CI does on a tag

| Workflow | Output |
|---|---|
| `release.yml` | the GitHub Release with the changes since the last tag (becomes "latest") |
| `docker.yml` | the app image `:X.Y.Z`, signed keyless with Sigstore by this workflow at that tag |
| `android.yml` | the release-signed APK + `SHA256SUMS-android`, attached to the release |

## What an install does (deploy/home/updater.sh)

1. Every 6 hours it asks GitHub for the latest release. Nothing happens if it's not newer, or if updates are off.
2. At 4 AM local time: pulls the image and checks its signature. The certificate must name
   `github.com/evsiu/evsiu-cinema/.github/workflows/docker.yml@refs/tags/vX.Y.Z`. No valid signature, no update.
3. Moves its checkout to the tag (compose files, setup tool), pins the image digest in `.env`, recreates the stack.
4. The app must report healthy within 3 minutes. If not, the previous tag and digest go back by themselves.
5. Re-runs the setup tool (new defaults), then writes the result to Settings › Setup.

The Fire TV app updates through the server: `apk-fetch` takes the APK from the latest release (checksum verified)
and the TV app offers it in Settings › This TV.

## Things that must stay true

- Friends' installs must be able to read the repository and the GHCR package `evsiu-cinema`. Both stay **private**:
  invite each friend to the repository, and in the package's settings (github.com/evsiu?tab=packages › evsiu-cinema ›
  Package settings) keep "Inherit access from source repository" on, so the invite also lets them pull the image.
  Each friend installs with their own read-only GitHub key (SELF-HOSTING.md, "Invited to a private copy").
  Removing someone from the repository stops their updates; their install keeps working on the version it has.
- Invited people get write access to a personal repository by default: protect `integration` (Settings › Branches)
  so only you can push or merge there.
- Never move or delete a published `v*` tag.
- Keep the Android keystore secret (`ANDROID_KEYSTORE_BASE64`) the same: a different signing key can't update an
  installed app.
- A release that changes saved data must migrate it on start: a rollback runs the older version on the same data.
