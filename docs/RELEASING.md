# Releasing: how a change reaches every install

```
merge to integration ──► CI tests ──► the creator's own server (as today)
        │
  Weekly release ──► tag vX.Y.Z ──► GitHub Release (notes)
                               ├──► app image ghcr.io/evsiu/evsiu-cinema:X.Y.Z, signed (Sigstore)
                               ├──► AltMount image ghcr.io/evsiu/evsiu-cinema-altmount
                               ├──► rclone image ghcr.io/evsiu/evsiu-cinema-rclone
                               └──► TV apps (Fire TV / Android TV APK, Samsung, LG) on the release
                                          │
              every home install (deploy/home) ◄── updater: check, verify, install, health check, roll back, finish setup
```

## Releases happen by themselves

`.github/workflows/release-weekly.yml` looks every day at 10 AM (Phoenix). Once the last release is 7 days old, if
`integration` has any change since it and CI passed on its head, it cuts the next patch version: GitHub Release, signed app
and AltMount images, TV apps. So every change, however small, reaches every install within about a week. Red CI waits for
the next day. CI that only ran out of time (a slow machine, no failed test) is started again by the same daily look, at most
twice. It also waits while the newest TV app builds on `integration` are red. Nothing runs on your PC.

A newer evsiu Home (repo `evsiu/evsiu-home`) counts as a change too. The same workflow checks every day that the newest release has
every device's app (`scripts/release-complete.mjs`) and builds again whatever is missing.

**Release now** (an urgent fix): Actions › Weekly release › Run workflow (patch, or minor for something new to see or do).
It skips the 7-day wait but still needs a change and green CI.

The release commit (the version in `package.json`) hangs off `integration`'s head and only the tag points at it
(`integration` is protected). Tags pushed by a workflow start nothing, so it starts the tag's workflows itself, at the tag.

`npm run release patch|minor` from a PC still works (it commits the bump onto `integration` and pushes the tag).

## What CI does on a tag

| Workflow | Output |
|---|---|
| `release.yml` | the GitHub Release with the changes since the last tag (becomes "latest") |
| `docker.yml` | the app image `:X.Y.Z`, signed keyless with Sigstore by this workflow at that tag |
| `altmount.yml` | the patched AltMount image the home install runs |
| `rclone.yml` | the patched rclone image the home install runs |
| `android.yml` | the release-signed APKs (Fire TV / Google TV, the Zidoo's, evsiu Home) + `SHA256SUMS-android`, attached to the release |
| `tizen-webos.yml` | the Samsung `.wgt` and LG `.ipk` |
| `updates.yml` | the real updater in Docker: install, update now, wait while watching, roll back |

## What an install does (deploy/home/updater.sh)

1. Every 6 hours it asks GitHub for the latest release. Nothing happens if it's not newer, or if updates are off.
2. Between 4 and 8 AM local time, once nothing is playing (or right away on **Update now**): pulls the image and checks its signature (without a GitHub key it builds the release on the computer instead). The certificate must name
   `github.com/evsiu/evsiu-cinema/.github/workflows/docker.yml@refs/tags/vX.Y.Z`. No valid signature, no update.
3. Moves its checkout to the tag (compose files, setup tool; files changed by hand are kept where they still fit, else set aside), downloads the services' new versions while everything still runs, pins the image digest in `.env`, recreates the stack.
4. The app must report healthy within 3 minutes, and say itself that it is the new version. If not, the previous tag and digest go back by themselves.
5. Finishes setup with the new version's setup tool, once per version (connects anything new, such as Bazarr or a new
   default), then writes how it ended (`result.json`, `update.log`) for Settings › Software update.

The TV apps update through the server: every 3 hours `apk-fetch` takes the APKs from the latest release (checksums verified; the
last good app stays until its successor is there), and each app is offered its own build only. See [every-device.md](every-device.md).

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
