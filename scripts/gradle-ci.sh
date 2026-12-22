#!/usr/bin/env bash
# Runs ./gradlew in the current directory and tries again only when a library download was refused
# (Maven Central answers 429 to busy GitHub runners). A compile error or failed test is never retried.
#   scripts/gradle-ci.sh <log file> <gradle arguments...>
set -uo pipefail

log="$1"; shift
refused='Received status code (429|5[0-9][0-9]) from server|Could not (GET|HEAD) .*(timed out|Connection reset)'

for wait in ${GRADLE_CI_WAITS:-45 120 240} last; do
  ./gradlew "$@" 2>&1 | tee "$log"
  code=${PIPESTATUS[0]}
  [ "$code" -eq 0 ] && exit 0
  if [ "$wait" = last ] || ! grep -qE "$refused" "$log"; then exit "$code"; fi
  if grep -qE '^e: |There were failing tests|Lint found errors' "$log"; then exit "$code"; fi
  echo "::warning title=gradle::A library download was refused. Trying again in ${wait} s."
  sleep "$wait"
done
