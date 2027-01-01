#!/bin/sh
# rclone's source at commit $1 with evsiu.patch on it, in the current folder (Dockerfile)
set -eu
git init -q .
git remote add origin https://github.com/rclone/rclone.git
git fetch -q --depth 1 origin "$1"
git -c advice.detachedHead=false checkout -q FETCH_HEAD
git apply --whitespace=nowarn "$(dirname "$0")/evsiu.patch"
