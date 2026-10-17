#!/usr/bin/env bash
# Shared helpers for the evsiu Proxmox scripts. Sourced, not executed.
# Every state-changing command goes through `run`, which only prints it under --dry-run.

DRY_RUN=${DRY_RUN:-0}
CHANGES=0

log()  { printf '\033[1m==>\033[0m %s\n' "$*"; }
ok()   { printf '    \033[32mok\033[0m  %s\n' "$*"; }
chg()  { printf '    \033[33m~~\033[0m  %s\n' "$*"; CHANGES=$((CHANGES + 1)); }
warn() { printf '    \033[31m!!\033[0m  %s\n' "$*" >&2; }
die()  { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

# run CMD...: execute, or print under --dry-run
run() {
  if [ "$DRY_RUN" = 1 ]; then
    printf '    [dry-run] %s\n' "$*"
  else
    "$@"
  fi
}

# write_file PATH MODE < content — only when the content differs; returns 0 if it changed (or would change)
write_file() {
  local path=$1 mode=$2 tmp
  tmp=$(mktemp)
  cat >"$tmp"
  if [ -f "$path" ] && cmp -s "$tmp" "$path"; then
    rm -f "$tmp"
    ok "$path unchanged"
    return 1
  fi
  chg "$path"
  if [ "$DRY_RUN" = 1 ]; then
    if [ -f "$path" ]; then diff -u "$path" "$tmp" | sed 's/^/      /' || true; else sed 's/^/      + /' "$tmp"; fi
    rm -f "$tmp"
  else
    install -D -m "$mode" "$tmp" "$path"
    rm -f "$tmp"
  fi
  return 0
}

# ensure_line FILE LINE — append LINE to FILE if no identical line exists
ensure_line() {
  local file=$1 line=$2
  if [ -f "$file" ] && grep -qxF -- "$line" "$file"; then
    ok "$file has: $line"
    return 1
  fi
  chg "$file += $line"
  if [ "$DRY_RUN" != 1 ]; then printf '%s\n' "$line" >>"$file"; fi
  return 0
}

need_root() {
  if [ "$DRY_RUN" != 1 ] && [ "$(id -u)" -ne 0 ]; then die "run as root on the Proxmox host (or add --dry-run)"; fi
}

is_proxmox() { command -v pveversion >/dev/null 2>&1; }

gib() { echo $(( $1 * 1024 * 1024 * 1024 )); }
