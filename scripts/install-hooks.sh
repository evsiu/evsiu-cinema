#!/bin/sh
# Point git at the repo's hooks (.githooks): post-commit pushes every commit to GitHub, pre-push also sends the version tags.
set -e
cd "$(dirname "$0")/.."
command -v git >/dev/null 2>&1 || exit 0
[ -d .git ] || exit 0
git config core.hooksPath .githooks
chmod +x .githooks/* 2>/dev/null || true
echo "git hooks installed (.githooks): every commit is pushed to origin; tags go with pushes"
