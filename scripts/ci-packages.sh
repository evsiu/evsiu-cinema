#!/usr/bin/env bash
# Installs Ubuntu packages, and the packages (and the browser) Playwright needs, on GitHub's machines.
#   scripts/ci-packages.sh [--browser webkit|firefox|chromium] [package ...]
# The mirror next to GitHub's machines crawls now and then: 28 to 40 minutes for what takes 5 seconds, until the job's own limit stopped it
# (25 Dec 2026). So the files are fetched first, with a limit; when that runs out, Ubuntu's own server takes over where it stopped. Only the
# fetching is ever cut off, never the installing.
set -euo pipefail
LIMIT="${CI_FETCH_LIMIT:-180}"
MIRRORS="${CI_MIRRORS:-/etc/apt/apt-mirrors.txt}"
browser=''
if [ "${1:-}" = '--browser' ]; then browser="$2"; shift 2; fi
packages=("$@")
if [ -n "$browser" ]; then
  # "sudo -- sh -c "apt-get update&& apt-get install -y --no-install-recommends libfoo libbar""
  read -r -a needs <<< "$(npx playwright install-deps --dry-run "$browser" | sed -n 's/.*--no-install-recommends \([^"]*\).*/\1/p' | tr '\n' ' ')"
  [ "${#needs[@]}" -gt 0 ] || { echo "Playwright's dry run named no packages: did its wording change?" >&2; exit 1; }
  packages+=("${needs[@]}")
fi
apt() { sudo timeout -k 10 "$LIMIT" apt-get -qq -o Acquire::Retries=3 -o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 "$@"; }
fetch() { apt update && apt install -y --no-install-recommends --download-only "${packages[@]}"; }
if ! fetch; then
  echo "::warning::the nearest Ubuntu mirror did not deliver within ${LIMIT} s: going on with the next one"
  [ -f "$MIRRORS" ] && sudo sed -i '/azure\.archive\.ubuntu\.com/d' "$MIRRORS"
  fetch
fi
sudo apt-get -qq install -y --no-install-recommends "${packages[@]}" > /dev/null
if [ -n "$browser" ]; then npx playwright install "$browser"; fi
