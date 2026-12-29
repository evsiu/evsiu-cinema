#!/usr/bin/env bash
# evsiu Media: one-command install on a Linux computer or NAS (Ubuntu, Debian, Fedora, TrueNAS SCALE, Unraid…). Docker and
# git are installed too when they're missing. In the server's own terminal:
#
#   curl -fsSL https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.sh | sudo bash
#
# On Windows, in PowerShell (install.ps1 makes a small Linux system for it, then runs this script there):
#
#   irm https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.ps1 | iex
#
# or, from a checkout:   sudo ./deploy/home/install.sh
#
# It asks for everything as it goes and says where to get each one (a folder, your Usenet provider and indexer, a TMDB
# token, an admin name), generates every other password and key, starts the stack, and wires the services together.
# Re-run it any time: it keeps your keys and data.
#   --yes            take the defaults / the values already in .env, ask nothing
#   --rollback       go back to the version that ran before the last update
#   --uninstall      stop and remove the containers (your files stay)
#   --tailscale      set up watching away from home (Tailscale) on an existing install
# Never prints a secret. Everything private stays in deploy/home/.env (mode 600) and the data folder.
#
# Private repository (you were invited): your read-only GitHub key goes in GITHUB_TOKEN, e.g.
#   curl -fsSL -H "Authorization: token $KEY" https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.sh | sudo EVSIU_GITHUB_TOKEN="$KEY" bash
# (it asks for it otherwise). See SELF-HOSTING.md, "GitHub key for a private copy".
set -euo pipefail

REPO=${GITHUB_RELEASE_REPO:-evsiu/evsiu-cinema}
SKIP_SETUP=qbittorrent,cleanuparr,maintainerr
YES=0
ACTION=install
for a in "$@"; do
  case $a in
    --yes|-y) YES=1 ;;
    --rollback) ACTION=rollback ;;
    --uninstall) ACTION=uninstall ;;
    --tailscale) ACTION=tailscale ;;
    -h|--help) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option $a (try --help)" >&2; exit 2 ;;
  esac
done

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
ok() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
die() { trap - EXIT; printf '\n\033[31m%s\033[0m\n' "$*" >&2; exit 1; }
# anything that stops the script without its own message still says what to do next
trap 'c=$?; [ $c = 0 ] || printf "\n\033[31mThe installer stopped early (the lines above say why). Running the same command again picks up where it stopped.\033[0m\n" >&2' EXIT
# someone to ask: /dev/tty exists even when nobody is there (a script, a cron job), so try to open it
tty_ok() { (: < /dev/tty) 2>/dev/null; }
is_wsl() { grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null; }
is_nas() { command -v midclt >/dev/null || [ -e /etc/unraid-version ] || [ -e /etc/synoinfo.conf ] || [ -e /etc/config/qpkg.conf ]; }
trim() { local v=$1; v=${v//$'\r'/}; v=${v#"${v%%[![:space:]]*}"}; printf '%s' "${v%"${v##*[![:space:]]}"}"; }
ask() { # ask VAR "Question" default [secret]
  local var=$1 q=$2 def=${3:-} secret=${4:-} cur
  cur=$(envget "$var")
  [ -n "$cur" ] && def=$cur
  if [ "$YES" = 1 ] || ! tty_ok; then envset "$var" "$def"; return; fi
  local shown=$def
  [ -n "$secret" ] && [ -n "$def" ] && shown="keep current"
  local ans
  if [ -n "$secret" ]; then read -r -s -p "  $q${shown:+ [$shown]}: " ans < /dev/tty; echo; else read -r -p "  $q${shown:+ [$shown]}: " ans < /dev/tty; fi
  ans=$(trim "$ans")   # a pasted value often brings a space along
  envset "$var" "${ans:-$def}"
}

case $(uname -s) in
  Linux) ;;
  Darwin) die "This is a Mac, and the server part needs Linux. Run this on a Linux computer or NAS (or a Windows PC, see SELF-HOSTING.md). This Mac can watch from it in any browser." ;;
  *) die "This is Windows. Close this window, open PowerShell and paste this instead:
  irm https://raw.githubusercontent.com/$REPO/integration/deploy/home/install.ps1 | iex" ;;
esac
[ "$(id -u)" = 0 ] || die "Run it with sudo (it creates folders and a mount)."

# GitHub key for a private repository: used for the release check, git and the image registry, never printed
GH_TOKEN=${EVSIU_GITHUB_TOKEN:-}
export GIT_TERMINAL_PROMPT=0   # a private repository: our own question below, never git's "Username for github.com"
gh_api() { curl -fsSL ${GH_TOKEN:+-H "Authorization: token $GH_TOKEN"} -H 'Accept: application/vnd.github+json' "https://api.github.com/repos/$REPO${1:+/$1}"; }
gh_git() { # git with the key as an HTTP header (nothing written to .git/config)
  if [ -n "$GH_TOKEN" ]; then git -c "http.https://github.com/.extraheader=AUTHORIZATION: basic $(printf 'x-access-token:%s' "$GH_TOKEN" | base64 | tr -d '\n')" "$@"
  else git "$@"; fi
}
key_steps() {
  echo "    1. Accept the GitHub invite (email from GitHub)."
  echo "    2. github.com › Settings › Developer settings › Personal access tokens › Tokens (classic) › Generate new token (classic)."
  echo "    3. Tick 'repo' and 'read:packages', choose 'No expiration', Generate, and copy the key."
}
# GitHub's API answers 60 questions an hour per home without a key: when it doesn't, ask git before calling the copy private
repo_visible() { gh_api "" >/dev/null 2>&1 || gh_git ls-remote -q "https://github.com/$REPO.git" HEAD >/dev/null 2>&1; }
latest_tag() {
  local t
  t=$(gh_api releases/latest 2>/dev/null | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -1 || true)
  [ -n "$t" ] || t=$(gh_git ls-remote --tags --refs "https://github.com/$REPO.git" 'v*' 2>/dev/null | sed 's|.*refs/tags/||' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1 || true)
  printf '%s' "$t"
}
need_key() { # ask for the GitHub key: required while the repository is private, asked for anyway while it is public
  if repo_visible; then
    # public today, private later: a key now means updates keep working after that, and the signed app downloads
    # ready-made instead of being built here. Enter skips.
    [ "${YES:-0}" = 1 ] || [ "${1:-}" = first ] || ! tty_ok && return 0
    echo "  Your GitHub key (this copy goes private soon: without a key, updates stop then). To make one:"
    key_steps
    read -r -s -p "  GitHub key (Enter to skip for now): " GH_TOKEN < /dev/tty; echo
    [ -z "$GH_TOKEN" ] && { warn "No GitHub key: updates are built on this computer, and stop once the copy is private (Settings › Software update will say so)"; return 0; }
    repo_visible || die "GitHub refused that key. Make a new one (steps above) and run this again."
    return 0
  fi
  tty_ok || die "This copy is private: run it again with EVSIU_GITHUB_TOKEN set to your GitHub key (see SELF-HOSTING.md)."
  echo "  This copy of evsiu Media is private, so it needs your GitHub key (read-only; it isn't shown). To make one:"
  key_steps
  read -r -s -p "  GitHub key: " GH_TOKEN < /dev/tty; echo
  repo_visible || die "That key can't see $REPO. Check you accepted the invite and the key has the 'repo' and 'read:packages' boxes ticked."
}

# ---------------------------------------------------------------- what has to be on the computer first
# Docker (with compose and buildx) and git. On an ordinary Linux computer the installer adds what's missing after one question;
# on a NAS they come from its own app screen. Every command reads /dev/null: this script itself may be arriving on stdin.
docker_up() {
  docker info >/dev/null 2>&1 && return 0
  if command -v systemctl >/dev/null && [ -d /run/systemd/system ]; then systemctl enable --now docker >/dev/null 2>&1 || true
  else service docker start >/dev/null 2>&1 </dev/null || true; fi
  for _ in 1 2 3 4 5 6 7 8 9 10; do docker info >/dev/null 2>&1 && return 0; sleep 1; done
  return 1
}
missing_tools() {
  local m=""
  command -v curl >/dev/null || m="$m curl"
  command -v git >/dev/null || m="$m git"
  if ! command -v docker >/dev/null; then m="$m docker"
  else
    docker compose version >/dev/null 2>&1 || m="$m docker-compose"
    docker buildx version >/dev/null 2>&1 || m="$m docker-buildx"
  fi
  printf '%s' "${m# }"
}
pkg() { # pkg NAME...: install with this computer's package manager
  if command -v apt-get >/dev/null; then DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@"
  else dnf install -y -q "$@"; fi >>"$PKG_LOG" 2>&1 </dev/null
}
get_tools() {
  local m ans pm=""
  m=$(missing_tools)
  if [ -n "$m" ]; then
    if ! is_nas; then for pm in apt-get dnf ""; do [ -z "$pm" ] || command -v "$pm" >/dev/null && break; done; fi
    [ -n "$pm" ] || die "Missing on this computer: $m.
  On a NAS, add Docker (with Compose) and git from its app screen; elsewhere see https://docs.docker.com/engine/install/. Then run this again."
    echo "  Missing on this computer: $m"
    if [ "$YES" = 0 ]; then
      tty_ok || die "Run this again with --yes to install what's missing ($m), or install it yourself first."
      read -r -p "  Install now? [Y/n]: " ans < /dev/tty
      case $ans in [nN]*) die "Install $m, then run this again." ;; esac
    fi
    # a computer that just started is often still updating itself: wait for that (up to 5 min) instead of failing on its lock
    if [ "$pm" = apt-get ]; then APT_CONFIG=$(mktemp); export APT_CONFIG; echo 'DPkg::Lock::Timeout "300";' > "$APT_CONFIG"; chmod 644 "$APT_CONFIG"; fi
    PKG_LOG=$(mktemp /tmp/evsiu-install.XXXXXX)
    echo "  Installing (1–3 min)…"
    [ "$pm" != apt-get ] || apt-get update -qq >>"$PKG_LOG" 2>&1 </dev/null || true
    case " $m " in *" curl "*) pkg curl ca-certificates || true ;; esac
    case " $m " in *" git "*) pkg git || true ;; esac
    case " $m " in *" docker "*)
      # Docker's own installer: the current version with compose and buildx, on Ubuntu, Debian, Fedora and their relatives.
      # A distribution it doesn't know: the distribution's own packages.
      { curl -fsSL https://get.docker.com -o "$PKG_LOG.sh" && sh "$PKG_LOG.sh" >>"$PKG_LOG" 2>&1 </dev/null; } \
        || pkg docker.io docker-compose-v2 docker-buildx || pkg docker.io docker-compose docker-buildx || true
      rm -f "$PKG_LOG.sh" ;;
    esac
    # Docker is here without its add-ons: from Docker's own packages, or the distribution's (Ubuntu's names, then Debian's)
    case " $m " in *" docker-compose "*) pkg docker-compose-plugin || pkg docker-compose-v2 || pkg docker-compose || true ;; esac
    case " $m " in *" docker-buildx "*) pkg docker-buildx-plugin || pkg docker-buildx || true ;; esac
    hash -r
    m=$(missing_tools)
    [ -z "$m" ] || { tail -5 "$PKG_LOG" >&2; die "Couldn't install: $m (the whole log: $PKG_LOG). Install it yourself (https://docs.docker.com/engine/install/), then run this again."; }
    rm -f "$PKG_LOG"
    ok "Installed what was missing"
  fi
  docker_up || die "Docker is installed but isn't running. Start it (sudo systemctl start docker, or the Apps screen on a NAS), then run this again."
  # two kinds of Docker that can't work: neither sees this computer's real folders, so the films' stream folder never appears
  case $(docker info --format '{{.DockerRootDir}}' 2>/dev/null) in
    /var/snap/*) die "This computer's Docker came from the Snap store, and that kind can't reach the folders this needs.
  Remove it (this removes its containers too): sudo snap remove docker
  Then run this again: it installs the normal Docker for you." ;;
  esac
  case $(docker info --format '{{.OperatingSystem}}' 2>/dev/null) in
    "Docker Desktop") die "This is Docker Desktop, which can't stream from a mounted folder. This needs Docker Engine:
  on Windows, paste the PowerShell line from SELF-HOSTING.md (it sets up its own); on Linux, uninstall Docker Desktop and run this again." ;;
  esac
}

# a folder this can live on: a Linux disk. Windows, USB-stick and network-share formats can't hold the owners and links it needs
fs_ok() { # fs_ok DIR
  local d=$1
  while [ ! -d "$d" ]; do d=$(dirname "$d"); done
  case $(stat -f -c %T "$d" 2>/dev/null) in v9fs|9p|ntfs*|fuseblk|exfat|msdos|vfat|cifs|smb*|tmpfs|ramfs|squashfs) return 1 ;; esac
}
free_gb() { # free space in GB; inside Windows the Linux disk claims 1 TB, so what its Windows drive really has left is the limit
  local f c w
  f=$(df -Pk "$1" 2>/dev/null | awk 'NR==2 {printf "%d", $4/1048576}')
  w=/mnt/$(cat /etc/evsiu-drive 2>/dev/null || echo c)   # install.ps1 notes which drive that is
  if is_wsl && [ -d "$w" ]; then c=$(df -Pk "$w" 2>/dev/null | awk 'NR==2 {printf "%d", $4/1048576}'); [ -n "$c" ] && [ "$c" -lt "${f:-0}" ] && f=$c; fi
  printf '%s' "$f"
}
# the disk pool with the most room, on a NAS or a computer with a data disk under /mnt
best_pool() {
  local p f best="" most=99
  ! is_wsl || return 0
  if [ -e /etc/unraid-version ]; then for p in /mnt/cache /mnt/user; do [ ! -d "$p" ] || { printf '%s' "$p"; return 0; }; done; fi
  for p in /mnt/*/; do
    p=${p%/}
    mountpoint -q "$p" 2>/dev/null && [ "$p" != /mnt/remote ] && fs_ok "$p" || continue
    f=$(free_gb "$p"); [ "${f:-0}" -gt "$most" ] && { most=$f; best=$p; }
  done
  printf '%s' "$best"
}

# ---------------------------------------------------------------- 0. get the bundle (when piped from curl)
# piped from curl there is no script file (BASH_SOURCE is empty): never take the current folder for the checkout,
# or a re-run from /opt/evsiu/deploy/home would skip moving the files to the newest release
HERE=/nonexistent
[ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ] && HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
if [ ! -f "$HERE/compose.yml" ]; then
  if is_wsl && [ -z "${EVSIU_WINDOWS:-}" ]; then
    warn "This is Linux inside Windows. The PowerShell line in SELF-HOSTING.md is the better way: it also lets your TVs"
    echo "    reach this computer and starts everything again after a restart. This one does neither."
  fi
  DIR=${EVSIU_DIR:-/opt/evsiu}
  # a NAS replaces its system folders on every update (TrueNAS) or restart (Unraid): keep the files on a pool there
  if [ -z "${EVSIU_DIR:-}" ] && [ ! -d "$DIR/.git" ] && is_nas; then pool=$(best_pool); [ -z "$pool" ] || DIR=$pool/evsiu-app; fi
  say "Checking what this computer has"
  get_tools
  curl -s -o /dev/null -m 15 https://github.com || die "This computer can't reach the internet (GitHub didn't answer). Check its network, then run this again."
  [ -n "$GH_TOKEN" ] || need_key first
  TAG=${EVSIU_REF:-$(latest_tag)}   # EVSIU_REF: a branch, tag or commit instead of the newest release (testing)
  [ -n "$TAG" ] || [ -z "$GH_TOKEN" ] || repo_visible || die "GitHub refused that key: make a new one (repo + read:packages) and run this again."
  [ -n "$TAG" ] || warn "Couldn't read the newest release from GitHub: using the newest files instead"
  say "Getting evsiu Media ${TAG:-(newest)} into $DIR"
  fresh=""
  if [ ! -d "$DIR/.git" ]; then   # also over what an earlier try or an uninstall left there (your data folder can be inside)
    fresh=-f
    mkdir -p "$DIR"
    git -c init.defaultBranch=main init -q "$DIR"
    git -C "$DIR" remote add origin "https://github.com/$REPO.git"
  fi
  case $TAG in v[0-9]*) ref="+refs/tags/$TAG:refs/tags/$TAG" ;; *) ref=${TAG:-HEAD} ;; esac
  gh_git -C "$DIR" fetch -q --depth 1 --no-tags origin "$ref" || die "Couldn't download the files from GitHub. Check the internet connection, then run this again."
  git -C "$DIR" -c advice.detachedHead=false checkout -q $fresh FETCH_HEAD \
    || die "Files in $DIR were changed by hand, so they can't be updated (listed above). Undo the changes with: sudo git -C $DIR checkout . 
  Then run this again."
  if is_wsl && ! grep -q '^is_wsl()' "$DIR/deploy/home/install.sh"; then
    die "The newest release (${TAG:-?}) can't run on Windows yet: the next one can. Try this again in a few days, or use a Linux computer or NAS."
  fi
  export EVSIU_GITHUB_TOKEN=$GH_TOKEN
  # releases 0.18.4 to 0.18.8 stop every first install at the storage plan ("plan: unbound variable": a local that was never
  # given a value). An empty `plan` handed down, and locals that start from it, is all their own script needs to go on.
  if grep -q '^  local free ram line conns pins cur plan k n val$' "$DIR/deploy/home/install.sh"; then
    exec env BASHOPTS=localvar_inherit plan= bash "$DIR/deploy/home/install.sh" "$@"
  fi
  exec bash "$DIR/deploy/home/install.sh" "$@"
fi
cd "$HERE"
BUNDLE=$(cd ../.. && pwd)
ENVF=$HERE/.env

# .env is read by docker compose too, where a plain $ # or quote means something: a value holding one (many passwords do) is
# kept in single quotes, the one form compose, the setup tool and this script all read back as typed
envq() { case $1 in *[\$\#\'\"\`]*|*[[:space:]]*) printf "'%s'" "${1//\'/\\\'}" ;; *) printf '%s' "$1" ;; esac; }
envget() {
  local v
  [ -f "$ENVF" ] || return 0
  v=$(grep -E "^$1=" "$ENVF" | tail -1 | cut -d= -f2- || true)
  case $v in \'?*\') v=${v#\'}; v=${v%\'}; v=${v//\\\'/\'} ;; esac
  printf '%s' "$v"
}
envset() { # replace or append KEY=value without printing it
  local k=$1 v=$2 tmp
  tmp=$(mktemp)
  grep -vE "^$k=" "$ENVF" > "$tmp" || true
  printf '%s=%s\n' "$k" "$(envq "$v")" >> "$tmp"
  cat "$tmp" > "$ENVF"
  rm -f "$tmp"
}
dc() { docker compose --env-file "$ENVF" "$@"; }
# every service's image. The places they come from refuse a busy moment ("toomanyrequests") and lines drop: ask again before
# giving up (what's already here isn't downloaded twice). All at once is fastest, but one refusal stops all of them, and asking for 15
# at once is what gets refused (five times in a row, 26 Dec 2026): from the second try on they come one by one, and each that
# arrives stays. An older compose can't leave out what's built here, so it can't tell.
download() {
  local wait s missing
  if ! dc pull --help 2>/dev/null | grep -e --ignore-buildable >/dev/null; then dc pull -q --ignore-pull-failures 2>/dev/null || true; return 0; fi
  dc pull -q --ignore-buildable 2>/dev/null && return 0
  missing=$(dc config --services 2>/dev/null) || return 1
  for wait in 5 15 30 60; do
    echo "  A download was cut short: trying again in $wait seconds, one at a time…"; sleep "$wait"
    set -- $missing; missing=
    for s in "$@"; do dc pull -q --ignore-buildable "$s" 2>/dev/null || missing="$missing $s"; done
    [ -n "$missing" ] || return 0
  done
  return 1
}

# ---------------------------------------------------------------- away from home (Tailscale, optional)
# Tailscale on this computer (not in a container: it covers the whole server and survives app updates), signed in to the
# owner's own account with a link (no keys to paste), and `tailscale serve`: a private https address that only the owner's
# own signed-in devices reach. Never Funnel (that would put it on the internet). Status for Settings > Setup goes in
# $DATA/config/evsiu/updater/away.json. Run on its own: install.sh --tailscale
away_from_home() { # away_from_home [force]
  local want=${AWAY_FROM_HOME:-$(envget AWAY_FROM_HOME)} port dns ip url st
  if [ "${1:-}" = force ]; then want=yes
  elif is_wsl; then
    [ "$YES" = 1 ] || { echo; echo "  Away from home (optional): install Tailscale on this Windows PC and on your phone (tailscale.com/download, same account)."; }
    return 0
  elif [ -z "$want" ] && [ "$YES" = 0 ] && tty_ok; then
    printf '\n  \033[1m%s\033[0m\n' "Away from home (optional): watch on your phone over 5G, a laptop, a hotel TV"
    echo "    Uses Tailscale (free): a private network of your own devices. Nothing is opened to the internet."
    read -r -p "  Set it up now? [y/N]: " ans < /dev/tty
    case $ans in [yY]*) want=yes ;; *) want=no ;; esac
  fi
  envset AWAY_FROM_HOME "${want:-no}"
  [ "$want" = yes ] || return 0
  port=$(envget APP_PORT); port=${port:-8095}
  st=$(envget EVSIU_DATA)/config/evsiu/updater
  if ! command -v tailscale >/dev/null; then
    if [ -e /usr/bin/midclt ] || [ -e /etc/synoinfo.conf ] || [ -e /etc/os-release.qnap ]; then
      warn "On this NAS, Tailscale comes from its app store:"
      echo "    1. Install Tailscale from the NAS's apps (TrueNAS: Apps > Discover; Synology: Package Center)"
      echo "    2. Sign in to your Tailscale account there"
      echo "    3. Run: sudo $HERE/install.sh --tailscale"
      return 0
    fi
    echo "  Installing Tailscale…"
    curl -fsSL https://tailscale.com/install.sh | sh >/dev/null 2>&1 || { warn "Couldn't install Tailscale: see https://tailscale.com/download/linux, then run: sudo $HERE/install.sh --tailscale"; return 0; }
  fi
  # tailscaled runs as a system service on most computers; without systemd (some NAS shells, containers) start it here
  if ! tailscale status >/dev/null 2>&1 && tailscale status 2>&1 | grep -q 'failed to connect'; then
    if command -v systemctl >/dev/null && [ -d /run/systemd/system ]; then systemctl enable --now tailscaled >/dev/null 2>&1 || true
    else
      mkdir -p /var/lib/tailscale
      nohup tailscaled --state=/var/lib/tailscale/tailscaled.state >/var/log/tailscaled.log 2>&1 &
      warn "Started Tailscale for now. This computer has no service manager: start it again after a restart with: sudo tailscaled --state=/var/lib/tailscale/tailscaled.state &"
    fi
    for _ in 1 2 3 4 5 6 7 8 9 10; do tailscale status 2>&1 | grep -q 'failed to connect' || break; sleep 1; done
  fi
  if ! tailscale status >/dev/null 2>&1; then
    echo "  Sign in to Tailscale: open the link below (on your phone is fine) and log in to your own account."
    tailscale up || { warn "Tailscale sign-in didn't finish. Run: sudo $HERE/install.sh --tailscale"; return 0; }
  fi
  ip=$(tailscale ip -4 2>/dev/null | head -1 || true)
  dns=$(tailscale status --json 2>/dev/null | sed -n 's/.*"DNSName": *"\([^"]*\)\.".*/\1/p' | head -1 || true)
  url=http://$ip:$port
  # the https address needs "HTTPS certificates" on in the tailnet; when it is off, tailscale prints the link to turn it on
  if [ -n "$dns" ] && timeout 60 tailscale serve --bg --https=443 "http://127.0.0.1:$port" >/dev/null 2>&1; then url=https://$dns
  else warn "Private https address not set up (turn on HTTPS certificates at https://login.tailscale.com/admin/dns, then run: sudo $HERE/install.sh --tailscale). The plain address works meanwhile."; fi
  mkdir -p "$st"
  printf '{"url":"%s","ip":"%s","at":%s}\n' "$url" "$ip" "$(date +%s)000" > "$st/away.json"
  ok "Away from home: $url"
  echo "    On your phone or laptop: install the Tailscale app, sign in to the same account, then open that address."
}

case $ACTION in
  tailscale) away_from_home force; exit 0 ;;
  rollback) dc exec -T updater sh "$HERE/updater.sh" rollback; exit $? ;;
  uninstall) dc --profile setup down; echo "Stopped. Your files are still in $(envget EVSIU_DATA)."; exit 0 ;;
esac


# ports the stack publishes (Jellyfin, Seerr, Radarr ×2, Sonarr ×2, Sportarr, Bazarr, Prowlarr, AltMount, the app). A port already used by
# something else on this computer would stop that service starting, so say which one now, not as a container error later.
check_ports() {
  command -v ss >/dev/null || return 0
  local app_port busy="" p
  app_port=$(envget APP_PORT); app_port=${app_port:-8095}
  local ours
  ours=$(docker ps --filter "label=com.docker.compose.project=evsiu" --format '{{.Ports}}' 2>/dev/null | tr ',' '\n' || true)
  for p in "$app_port" 8096 5055 7878 7879 8989 8990 1867 6767 9696 3000; do
    ss -Hltn "sport = :$p" 2>/dev/null | grep -q . || continue
    # ours from an earlier run (compose.yml `name: evsiu`): fine
    # (read from the containers' own port lists: the `publish=` filter finds nothing on some Docker versions, e.g. 29)
    printf '%s\n' "$ours" | grep -qE ":$p->" && continue
    busy="$busy $p"
  done
  [ -z "$busy" ] && return 0
  case " $busy " in *" $app_port "*) echo "  Port $app_port (the app) is taken: put another free port in APP_PORT= in $ENVF and run this again." ;; esac
  die "These ports are already used by something else on this computer:$busy
  Often another Jellyfin, Radarr, Sonarr or Prowlarr. Stop it (or uninstall it), then run this again."
}

# a container of someone else's with one of our names stops `up` too, even when it is switched off
check_names() {
  local n p theirs=""
  for n in $(sed -n 's/^ *container_name: *//p' compose.yml); do
    p=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$n" 2>/dev/null) || continue
    [ "$p" = evsiu ] || theirs="$theirs $n"
  done
  [ -z "$theirs" ] || die "This computer already has containers with these names:$theirs
  This install brings its own. Remove them if you don't need them (sudo docker rm -f$theirs; their settings folders stay), then run this again."
}

# the answers, checked where that is quick and certain; a problem is said in plain words with what to do
check_answers() {
  local free host port user pass tok code
  # disk
  mkdir -p "$DATA" 2>/dev/null || die "Can't create $DATA: pick another folder."
  free=$(free_gb "$DATA")
  if [ -n "$free" ]; then
    [ "$free" -ge 20 ] || [ -z "${EVSIU_WINDOWS:-}" ] || die "Only ${free} GB free on this PC's drive. It needs at least 20 GB (100 GB is comfortable). Free some space, or paste the line again and pick another drive."
    [ "$free" -ge 20 ] || die "Only ${free} GB free in $DATA. It needs at least 20 GB (100 GB is comfortable). Pick a bigger folder."
    [ "$free" -ge 80 ] || warn "${free} GB free in $DATA. It works, but 100 GB or more is comfortable."
  fi
  # Usenet provider: reachable, and the login works (over TLS, the way AltMount connects)
  host=$(envget USENET_HOST); port=$(envget USENET_PORT); user=$(envget USENET_USER); pass=$(envget USENET_PASS)
  if [ -z "$host" ]; then
    warn "No Usenet provider yet: nothing will play until you add it. Run this again with its details."
  elif ! timeout 8 bash -c "exec 3<>/dev/tcp/$host/${port:-563}" 2>/dev/null; then
    warn "Can't reach your Usenet provider at $host:${port:-563}. Check the server address and port in its welcome email."
  elif command -v openssl >/dev/null && [ -n "$user" ]; then
    code=$(printf 'AUTHINFO USER %s\r\nAUTHINFO PASS %s\r\nQUIT\r\n' "$user" "$pass" \
      | timeout 15 openssl s_client -quiet -connect "$host:${port:-563}" -servername "$host" 2>/dev/null | awk '/^(281|481|482|502)/ {print $1; exit}' || true)   # awk leaves at the answer, which "breaks" the pipe
    case $code in
      281) ok "Usenet provider: signed in" ;;
      481|482) die "Your Usenet provider refused the user name or password. Check them (they're in its welcome email) and run this again." ;;
      502) warn "Your Usenet provider says too many connections are in use right now. Close other Usenet apps; it works once they're free." ;;
      *) warn "Couldn't confirm the Usenet login (the provider may need a different port). Settings > Setup > Usenet provider > Test checks it later." ;;
    esac
  fi
  # TMDB token: one call to TMDB only
  tok=$(envget TMDB_READ_TOKEN)
  if [ -z "$tok" ]; then
    warn "No TMDB token yet: the app has no artwork until you add it (Settings > Setup > TMDB)."
  else
    code=$(curl -s -o /dev/null -w '%{http_code}' -m 10 -H "Authorization: Bearer $tok" https://api.themoviedb.org/3/configuration || true)
    case $code in
      200) ok "TMDB token works" ;;
      401) die "TMDB refused that token. Copy the long 'API Read Access Token' (not the short API Key) from themoviedb.org > Settings > API, and run this again." ;;
      *) warn "Couldn't reach TMDB to check the token (no internet?). Settings > Setup > TMDB > Test checks it later." ;;
    esac
  fi
}

# after start: anything not healthy is named, with the one command that shows why
report_health() {
  local bad="" s st
  for s in evsiu-cinema jellyfin seerr radarr radarr-4k sonarr sonarr-4k sportarr bazarr prowlarr altmount rclone; do
    st=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$s" 2>/dev/null || echo missing)
    case $st in healthy|running) ;; *) bad="$bad $s($st)" ;; esac
  done
  if [ -n "$bad" ]; then
    warn "Not healthy yet:$bad"
    echo "    See why: sudo docker logs --tail 50 <name>   (a slow first start often fixes itself in a few minutes)"
  else
    ok "All services healthy"
  fi
}

# ---------------------------------------------------------------- the playback storage plan
# How much disk and memory the caches that make start, re-open, resume and jumps fast may use, worked out from this
# computer (free disk, memory, line speed, Usenet connections). Shown with what it means; a number changes one value.
# The same maths as Settings > Setup > Storage and speed (shared/storage-plan.ts), where it can be changed later.
plan_js() { docker run --rm -v "$BUNDLE:/b:ro" "node:$(envget NODE_TAG)" node --no-warnings /b/deploy/home/plan.mjs "$@"; }
line_mbps() { # four downloads side by side for ~6 s from Cloudflare's speed test (nothing about this computer is sent)
  local f i tot
  f=$(mktemp -d)
  # 25 MB pieces, one after another: the test site refuses a single 200 MB one, which read as a speed of 0
  for i in 1 2 3 4; do
    ( end=$(($(date +%s) + 6))
      while left=$((end - $(date +%s))); [ "$left" -gt 0 ]; do
        n=$(curl -s -o /dev/null -m "$left" -w '%{http_code} %{size_download}' 'https://speed.cloudflare.com/__down?bytes=25000000' || true)
        case $n in "200 "*) echo "${n#200 }" ;; *) break ;; esac
      done > "$f/$i" ) &
  done
  wait
  tot=$(cat "$f"/* | awk '{t += $1} END {printf "%d", t / 1000}')
  rm -rf "$f"
  [ "$tot" -gt 1000 ] && echo $((tot * 8 / 6 / 1000)) || echo 0
}
storage_plan() {
  local free ram line conns pins cur plan="" k n val
  say "Playback storage"
  # disk the caches may use: free now, plus what an earlier plan's caches may already hold
  free=$(free_gb "$DATA")
  cur=0; for k in STORAGE_OPENINGS_GB STORAGE_RECENT_GB VFS_CACHE_MAX_GB; do n=$(envget $k); cur=$((cur + ${n:-0})); done
  ram=$(awk '/MemTotal/{printf "%.1f", $2/1048576}' /proc/meminfo)
  line=$(envget LINE_MBPS)
  if [ -z "$line" ] || [ "$YES" = 0 ]; then echo "  Measuring your internet speed (6 s)…"; line=$(line_mbps); envset LINE_MBPS "$line"; fi
  conns=$(envget USENET_CONNECTIONS); conns=${conns:-20}
  pins=false; case "$(envget ALTMOUNT_IMAGE):$(envget ALTMOUNT_TAG)" in *evsiu*) pins=true ;; esac
  M="{\"freeGb\":$((free + cur)),\"ramGb\":$ram,\"lineMbps\":${line:-0},\"connections\":$conns,\"pins\":$pins}"
  [ "${line:-0}" -gt 0 ] || M="{\"freeGb\":$((free + cur)),\"ramGb\":$ram,\"connections\":$conns,\"pins\":$pins}"
  if [ -n "$(envget STORAGE_OPENINGS_GB)" ]; then
    plan="{\"openingsGb\":$(envget STORAGE_OPENINGS_GB),\"recentGb\":$(envget STORAGE_RECENT_GB),\"streamGb\":$(envget VFS_CACHE_MAX_GB),\"parts\":$(envget RCLONE_STREAMS),\"keepDays\":$(envget STORAGE_KEEP_DAYS)}"
    plan=$(plan_js set "$M" "$plan" 0 0 2>/dev/null) || plan=""
  fi
  [ -n "$plan" ] || plan=$(plan_js recommend "$M")
  echo "  For this computer: ${free} GB free in $DATA, ${ram} GB memory, $([ "${line:-0}" -gt 0 ] && echo "$line Mbit/s" || echo "internet speed not measured"), ${conns} Usenet connections"
  echo
  plan_js show "$M" "$plan"
  while [ "$interactive" = 1 ]; do
    echo
    read -r -p "  Enter to use it, a number to change that value, r for the recommended plan: " k < /dev/tty
    case $k in
      '') break ;;
      r|R) plan=$(plan_js recommend "$M") ;;
      [1-9]) read -r -p "  New value: " val < /dev/tty
        case $val in ''|*[!0-9]*) warn "A whole number, please"; continue ;; esac
        plan=$(plan_js set "$M" "$plan" "$k" "$val") ;;
      *) continue ;;
    esac
    echo
    plan_js show "$M" "$plan"
  done
  plan_js env "$M" "$plan" | while IFS= read -r line; do envset "${line%%=*}" "${line#*=}"; done
  ok "Storage plan saved (change it any time: Settings > Setup > Storage and speed)"
}

# ---------------------------------------------------------------- 1. this computer
say "1/6 Checking this computer"
get_tools
compose_v=$(docker compose version --short 2>/dev/null | sed 's/^v//; s/[^0-9.].*//')
[ "$(printf '%s\n' 2.20 "${compose_v:-0}" | sort -V | head -1)" = 2.20 ] || die "Docker Compose $compose_v is too old (2.20 or newer is needed). Update Docker (https://docs.docker.com/engine/install/), then run this again."
[ -e /dev/fuse ] || modprobe fuse 2>/dev/null || true
[ -e /dev/fuse ] || die "/dev/fuse is missing (needed to stream). On a VM or LXC, enable FUSE for it."
[ "$(uname -m)" = x86_64 ] || echo "  Note: $(uname -m) — the app image is built for x86-64; it will be built here instead."
mem=$(awk '/MemTotal/{printf "%d", $2/1048576}' /proc/meminfo)
[ "$mem" -ge 7 ] || echo "  Note: ${mem} GB of memory; 8 GB or more is recommended."
df_root=$(df -Pk / | awk 'NR==2 {printf "%d", $4/1048576}')
[ "${df_root:-99}" -ge 10 ] || warn "Only ${df_root} GB free for Docker's own files (/). The first start downloads about 5 GB."
curl -s -o /dev/null -m 10 https://api.github.com || die "This computer can't reach the internet (GitHub didn't answer). Check its network, then run this again."
check_names
check_ports
ok "Docker $(docker version --format '{{.Server.Version}}'), ${mem} GB memory"

# ---------------------------------------------------------------- 2. answers
say "2/6 A few questions (Enter keeps the value in brackets)"
[ -f "$ENVF" ] || { cp .env.example "$ENVF"; }
chmod 600 "$ENVF"
# the pinned image tags come from the main stack's list, so both stacks move together
grep -E '^[A-Z0-9_]+_(TAG|IMAGE)=' ../.env.example | grep -v '^EVSIU_IMAGE=' | sed -E 's/[[:space:]]+#.*$//' | while IFS= read -r line; do envset "${line%%=*}" "${line#*=}"; done
grep -q '^COSIGN_TAG=' "$ENVF" || envset COSIGN_TAG v2.4.1
# the GitHub key (private copies only): kept in .env for the updater, the app downloads and the image registry
[ -n "$GH_TOKEN" ] || GH_TOKEN=$(envget GITHUB_TOKEN)
[ -n "$GH_TOKEN" ] || need_key
if [ -n "$GH_TOKEN" ]; then
  envset GITHUB_TOKEN "$GH_TOKEN"
  if ! printf '%s' "$GH_TOKEN" | docker login ghcr.io -u token --password-stdin >/dev/null 2>&1; then
    die "The GitHub key was refused by ghcr.io (it needs 'read:packages')."
  fi
  ok "Signed in to the image registry"
fi

defdata=/opt/evsiu/data
pool=$(best_pool); [ -z "$pool" ] || defdata=$pool/evsiu
while :; do
  ask EVSIU_DATA "Folder for everything (needs ~100 GB free)" "$defdata"
  d=$(envget EVSIU_DATA); why=""
  case $d in /*) ;; *) why="Type the whole path, starting with / (for example $defdata)." ;; esac
  case $d in *[!A-Za-z0-9._/-]*) why="Use a folder name with only letters, numbers, dots and dashes (no spaces)." ;; esac
  [ -n "$why" ] || fs_ok "$d" || why="$d is on a Windows, USB-stick or network-share disk, which can't hold what this needs. Pick a folder on a Linux disk."
  [ -n "$why" ] || break
  envset EVSIU_DATA ""
  { [ "$YES" = 0 ] && tty_ok; } || die "$why"
  warn "$why"
done

interactive=0; [ "$YES" = 0 ] && tty_ok && interactive=1
# the how-to lines show only when someone is there to answer (not with --yes)
step() { [ "$interactive" = 1 ] && printf '\n  \033[1m%s\033[0m\n' "$*"; return 0; }
tip() { [ "$interactive" = 1 ] && printf '    %s\n' "$@"; return 0; }
# accounts now, or later in Settings > Setup (every one has a row there with the same steps): a newcomer can get the
# server running first and sign up for the accounts afterwards
later=0
if [ "$interactive" = 1 ] && [ -z "$(envget USENET_HOST)$(envget TMDB_READ_TOKEN)" ]; then
  echo
  echo "  It needs three accounts: a Usenet provider, a Usenet indexer and TMDB (free)."
  read -r -p "  Set them up now? [Y/n] (n = start without them, finish later in the app: Settings > Setup): " ans < /dev/tty
  case $ans in [nN]*) later=1 ;; esac
fi
if [ "$later" = 1 ]; then
  ok "Accounts: later, in the app (Settings > Setup)"
else
step "Account 1 of 3: your Usenet PROVIDER (paid; the films and shows stream from it)"
if [ -z "$(envget USENET_HOST)" ]; then
  tip "No account yet? Sign up now (any provider works; this is what we use):" \
      "  https://www.newshosting.com  > pick a plan (Unlimited) > choose a user name and password > pay." \
      "The welcome email (and your account page) has everything asked below."
fi
ask USENET_PROVIDER "Which provider? (newshosting, or type 'other')" newshosting
case $(envget USENET_PROVIDER | tr 'A-Z' 'a-z') in
  newshosting*) host_def=""; [ "$interactive" = 1 ] && host_def=news.newshosting.com
    tip "Newshosting: the server and port are filled in. User name = the one you chose at sign-up," \
        "password = your Newshosting password. Its plans allow 30 (Lite) or 100 connections: 20 is plenty." ;;
  *) host_def=""
    tip "Look in the provider's welcome email for: server address, SSL port, user name, password, connections." ;;
esac
ask USENET_HOST "Server address" "$host_def"
h=$(envget USENET_HOST); h=${h#*://}; h=${h%%/*}; case $h in *:*) envset USENET_PORT "${h##*:}"; h=${h%%:*} ;; esac; envset USENET_HOST "$h"   # "https://news.example.com:563" is fine too
ask USENET_PORT "SSL port (usually 563)" 563
ask USENET_USER "User name" ""; ask USENET_PASS "Password (not shown as you type)" "" secret
ask USENET_CONNECTIONS "Connections to use (20 is plenty; no more than your plan allows)" 20

step "Account 2 of 3: your Usenet INDEXER (the search engine that finds titles on your provider)"
if [ -z "$(envget USENET_INDEXER_API_KEY)" ]; then
  tip "No account yet? NZBgeek is what we use: https://nzbgeek.info > Register > confirm the email >" \
      "buy a membership (the yearly one is enough; free accounts can't be used by apps)." \
      "Then open your account (your user name, top right) and copy the API key."
fi
tip "Other indexers work too: DrunkenSlug, NZBFinder, NzbPlanet… (or paste an indexer's web address)."
ask USENET_INDEXER_NAME "Indexer name" NZBgeek
ask USENET_INDEXER_API_KEY "$(envget USENET_INDEXER_NAME) API key (Enter to skip and add it later)" "" secret
if [ -n "$(envget USENET_INDEXER_API_KEY)" ]; then
  tip "A second indexer helps when one is down or hits its daily limit (optional)."
  ask USENET_INDEXER2_NAME "Second indexer name (Enter for none)" ""
  if [ -n "$(envget USENET_INDEXER2_NAME)" ]; then ask USENET_INDEXER2_API_KEY "$(envget USENET_INDEXER2_NAME) API key" "" secret; fi
fi

step "Account 3 of 3: TMDB (free; every poster, logo and trailer comes from it)"
if [ -z "$(envget TMDB_READ_TOKEN)" ]; then
  tip "1. Sign up: https://www.themoviedb.org/signup (confirm the email)" \
      "2. Open https://www.themoviedb.org/settings/api > create (request) an API key > Developer > accept >" \
      "   fill in the short form (personal use; any app name, and e.g. http://localhost as the web address)." \
      "3. Copy the LONG 'API Read Access Token' (starts with eyJ…), not the short 'API Key'."
fi
ask TMDB_READ_TOKEN "TMDB API Read Access Token" "" secret
fi
echo
ask JELLYFIN_ADMIN_USER "Admin name" admin

DATA=$(envget EVSIU_DATA)
[ -n "$DATA" ] || die "No data folder."
check_answers
storage_plan
tz=$(cat /etc/timezone 2>/dev/null || timedatectl show -p Timezone --value 2>/dev/null || echo UTC)
[ -n "$(envget TZ)" ] || envset TZ "$tz"
if [ -z "$(envget PUID)" ]; then
  if getent passwd apps >/dev/null; then envset PUID "$(id -u apps)"; envset PGID "$(id -g apps)"   # TrueNAS SCALE
  else envset PUID "${SUDO_UID:-1000}"; envset PGID "${SUDO_GID:-1000}"; fi
fi
PUID=$(envget PUID); PGID=$(envget PGID)
# "home" = the networks this computer sits on, minus ones that aren't one household: Docker/LXD/VM bridges and VPN links,
# carrier-grade NAT (100.64.0.0/10: a building's or ISP's shared network) and anything wider than a /16. Profiles open with
# one tap at home, so a shared network must not count as home.
lan="" wide=""
while read -r net dev; do
  case $dev in docker*|br-*|veth*|lxdbr*|lxcbr*|virbr*|vmnet*|tailscale*|wg*|tun*|tap*|zt*|cni*|flannel*|podman*) continue ;; esac
  # inside Windows everyone at home arrives through Windows itself (its firewall lets in only the home network)
  if is_wsl && [ "$dev" = eth0 ]; then lan="${lan:+$lan,}$net"; continue; fi
  case $net in 172.1[6-9].*|172.2[0-9].*|172.3[01].*|169.254.*) continue ;; esac
  o2=$(printf '%s' "$net" | cut -d. -f2); bits=${net##*/}; [ "$bits" = "$net" ] && bits=32
  if [ "${net%%.*}" = 100 ] && [ "$o2" -ge 64 ] && [ "$o2" -le 127 ]; then wide="$wide $net"; continue; fi
  [ "$bits" -lt 16 ] && { wide="$wide $net"; continue; }
  lan="${lan:+$lan,}$net"
done <<EOF
$( (ip -o -4 route show scope link 2>/dev/null || true) | awk '{for (i = 2; i < NF; i++) if ($i == "dev") {print $1, $(i + 1); break}}')
EOF
[ -n "$wide" ] && warn "Not counted as home (shared or very wide networks):$wide. To trust one anyway: LAN_TRUST=<network> in $ENVF, then run this again."
# worked out again on every run (a moved computer gets its new network); LAN_TRUST adds the owner's own extra networks
extra=$(envget LAN_TRUST)
envset LAN_CIDRS "${lan:-192.168.0.0/16,10.0.0.0/8}${extra:+,$extra}"
envset ALLOWED_HOSTS "$(uname -n),$(uname -n).local${EVSIU_WINDOWS:+,$EVSIU_WINDOWS}"
envset EVSIU_BUNDLE "$BUNDLE"
files=compose.yml
# (Windows shows a graphics device too, but not one Jellyfin can use)
if [ -e /dev/dri/renderD128 ] && ! is_wsl; then files=compose.yml:gpu.yml; envset RENDER_GID "$(stat -c %g /dev/dri/renderD128)"; fi
envset COMPOSE_FILE "$files"
ok "Answers saved in deploy/home/.env (private, not part of git)"

# ---------------------------------------------------------------- 3. folders and the stream mount
say "3/6 Folders"
mkdir -p "$DATA"/{config/{altmount,jellyfin,seerr,radarr,radarr-4k,sonarr,sonarr-4k,sportarr,bazarr,prowlarr,recyclarr,evsiu/updater},cache/{rclone,jellyfin,evsiu,heads},apk,remote}
mkdir -p "$DATA"/media/{movies,tv,movies-4k,tv-4k,sports,keep/movies,keep/tv,recordings,.altmount/completed}
chown -R "$PUID:$PGID" "$DATA"/config "$DATA"/cache "$DATA"/apk "$DATA"/media
# rclone mounts inside remote/: the folder must be a shared mount so every container sees the stream files
if [ "$(findmnt -no PROPAGATION "$DATA/remote" 2>/dev/null)" != shared ]; then
  mountpoint -q "$DATA/remote" || mount --bind "$DATA/remote" "$DATA/remote"
  mount --make-rshared "$DATA/remote"
fi
if command -v systemctl >/dev/null && [ -d /run/systemd/system ]; then
  cat > /etc/systemd/system/evsiu-remote.service <<EOF
[Unit]
Description=evsiu Media: shared mount for the stream folder
Before=docker.service
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh -c 'mountpoint -q "$DATA/remote" || mount --bind "$DATA/remote" "$DATA/remote"; mount --make-rshared "$DATA/remote"'
[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload && systemctl enable -q evsiu-remote.service 2>/dev/null || true
fi
[ -f /etc/version ] && grep -qi truenas /etc/version 2>/dev/null && echo "  TrueNAS: also add this as a Post Init script (System > Advanced > Init/Shutdown Scripts): mount --bind $DATA/remote $DATA/remote; mount --make-rshared $DATA/remote"
ok "$DATA"

# ---------------------------------------------------------------- 4. keys and passwords
say "4/6 Generating passwords and keys"
seed_out=$(docker run --rm -v "$(cd .. && pwd):/work" -v "$DATA/config:/appdata" -e EVSIU_ENV=/work/home/.env -e EVSIU_APPDATA=/appdata -e EVSIU_STACK=home \
  "node:$(envget NODE_TAG)" node /work/setup/dist/cli.js seed)
printf '%s\n' "$seed_out" | sed 's/^/  /'
case $seed_out in *"wrote /appdata/altmount/config.yaml"*) AM_CONF_CHANGED=1 ;; esac
chmod 600 "$ENVF"

# ---------------------------------------------------------------- 5. start
say "5/6 Starting (the first time downloads about 5 GB)"
# the app: the signed image of this release, else built right here from the checkout
ver=$(git -C "$BUNDLE" describe --tags --exact-match 2>/dev/null || true)
cur_img=$(envget EVSIU_IMAGE)
if [ -z "$cur_img" ] || [ "$ver" != "$(envget EVSIU_VERSION)" ] || { [ "$cur_img" = evsiu-cinema:local ] && ! docker image inspect evsiu-cinema:local >/dev/null 2>&1; }; then
  img=""
  if [ -n "$ver" ] && docker pull -q "ghcr.io/$REPO:${ver#v}" >/dev/null 2>&1; then
    ref=$(docker image inspect --format '{{index .RepoDigests 0}}' "ghcr.io/$REPO:${ver#v}")
    if GITHUB_TOKEN=$GH_TOKEN EVSIU_BUNDLE=$BUNDLE sh ./updater.sh verify "$ref" >/dev/null 2>&1; then img=$ref; ok "App $ver (signature checked)"; fi
  fi
  if [ -n "$img" ]; then envset EVSIU_IMAGE "$img"
  else
    # a re-run on a newer release: the old image is kept to roll back to
    docker image inspect evsiu-cinema:local >/dev/null 2>&1 && docker tag evsiu-cinema:local evsiu-cinema:prev
    envset EVSIU_IMAGE evsiu-cinema:local
    echo "  Building the app here${ver:+ ($ver)} (3–10 min)…"
    dc build -q app || { envset EVSIU_IMAGE "$cur_img"; die "The app couldn't be built here (the lines above say why; often a full disk or a dropped download). Run this again to retry."; }
    ok "App built on this computer"
  fi
fi
[ -n "$ver" ] && envset EVSIU_VERSION "$ver"
pulled=true
download || { pulled=false; warn "Not everything could be downloaded yet"; }
# AltMount reads its config once: restart it (before `up` waits on its health) when seed just fixed an existing one
if [ "${AM_CONF_CHANGED:-0}" = 1 ] && [ -n "$(docker ps -q --filter name=^altmount$)" ]; then docker restart altmount >/dev/null; fi
if ! dc up -d --remove-orphans; then
  # name the service that didn't start and where its own words are (a crash often shows only in `docker logs`, not its log file)
  failed=$(docker ps -a --filter "label=com.docker.compose.project=evsiu" --format '{{.Names}} {{.Status}}' 2>/dev/null \
    | awk '/unhealthy|Restarting|Exited|Created/ {print $1}' | paste -sd' ' -)
  echo
  [ -n "$failed" ] || $pulled || die "Some downloads didn't finish (the lines above say which). Check the internet connection, wait a few minutes, then run this again: it keeps your answers and what it already downloaded."
  warn "Some services didn't start${failed:+: $failed}"
  for f in $failed; do echo "    See why: sudo docker logs --tail 50 $f"; done
  [ -n "$failed" ] || echo "    See why: sudo docker ps -a   then   sudo docker logs --tail 50 <name>"
  die "Fix what the log says (or send it to whoever helps you), then run this again: it keeps your answers."
fi
# the updater keeps running the script it started with: restart it so it runs this version's
docker restart evsiu-updater >/dev/null 2>&1 || true
ok "Started"

# ---------------------------------------------------------------- 6. wire it together
say "6/6 Connecting the services (2–5 min)"
for s in radarr radarr-4k sonarr sonarr-4k sportarr bazarr jellyfin; do
  for _ in $(seq 1 60); do [ "$(docker inspect -f '{{.State.Health.Status}}' "$s" 2>/dev/null)" = healthy ] && break; sleep 5; done
done
dc run --rm -T recyclarr sync </dev/null >/dev/null 2>&1 && ok "Quality profiles" || echo "  Quality profiles: will retry tonight"
wired=0
apply_out=$(dc --profile setup run --rm -T setup apply --skip "$SKIP_SETUP" </dev/null 2>&1) || wired=$?
printf '%s\n' "$apply_out" | grep -E '✗ failed|⏸ blocked|\[blocked\]|has no Usenet indexer called' | { if [ -n "$(envget USENET_HOST)" ]; then cat; else grep -v '⏸ blocked: .*USENET_' || true; fi; } | sed 's/^ */  /' || true
# a wrong indexer key is the one answer only Prowlarr can check (it tests the key as it saves): say why and ask again
for _ in 1 2; do
  case $apply_out in *"indexer "*"refused the API key"*) ;; *) break ;; esac
  [ "$YES" = 0 ] && tty_ok || break
  warn "Your indexer didn't accept the API key. Copy it again from the indexer's account page (it needs a paid membership)."
  ask USENET_INDEXER_API_KEY "$(envget USENET_INDEXER_NAME) API key" "" secret
  if [ -n "$(envget USENET_INDEXER2_NAME)" ]; then ask USENET_INDEXER2_API_KEY "$(envget USENET_INDEXER2_NAME) API key" "" secret; fi
  wired=0
  apply_out=$(dc --profile setup run --rm -T setup apply --only prowlarr </dev/null 2>&1) || wired=$?
  printf '%s\n' "$apply_out" | grep -E '✗ failed|\[blocked\]|\[manual\]' | sed 's/^ */  /' || true
done
indexer_missing=0
case $apply_out in
  *"indexer "*"refused"*|*"has no Usenet indexer called"*|*"no indexers yet"*) indexer_missing=1 ;;
  *) if [ -n "$(envget USENET_INDEXER_API_KEY)" ]; then ok "Usenet indexer $(envget USENET_INDEXER_NAME) is in Prowlarr"; fi ;;
esac
if [ "$wired" = 0 ]; then ok "Services connected"; [ -z "$ver" ] || echo "$ver" > "$DATA/config/evsiu/updater/setup-done"
elif [ -z "$(envget USENET_HOST)" ] && ! printf '%s\n' "$apply_out" | grep -v '⏸ blocked: .*USENET_' | grep -qE '✗ failed|⏸ blocked'; then
  ok "Services connected (your Usenet provider joins them once you add it)"
else warn "Some connections didn't finish (listed above). Run this again in a few minutes; it picks up where it stopped."; fi
# AltMount starts before rclone mounts the stream folder and only sees it if the mount carries over between containers. Without it every
# fetched title stays "on the NAS, but the library cannot see it" (seen on a test install, 10 Dec 2026). Re-share and restart once.
am_sees() { docker exec altmount sh -c "grep -q ' /mnt/remote/altmount fuse' /proc/mounts" 2>/dev/null; }
if ! am_sees; then
  mount --make-rshared "$DATA/remote" 2>/dev/null || true
  dc restart altmount rclone >/dev/null 2>&1; sleep 20
  dc restart radarr radarr-4k sonarr sonarr-4k >/dev/null 2>&1
  am_sees && ok "Stream folder shared" || warn "AltMount can't see the stream folder. Restart the computer, then run this again."
fi
dc restart jellyfin >/dev/null
dc up -d app >/dev/null
for _ in $(seq 1 36); do [ "$(docker inspect -f '{{.State.Health.Status}}' evsiu-cinema 2>/dev/null)" = healthy ] && break; sleep 5; done
# what Radarr and Sonarr connect to in the app itself had to wait until it runs (deploy/setup/src/app-link.ts)
if [ -f "$DATA/config/evsiu/updater/app-waits" ]; then
  dc --profile setup run --rm -T setup apply --only radarr,radarr-4k,sonarr,sonarr-4k --skip "$SKIP_SETUP" </dev/null >/dev/null 2>&1 || true
  if [ -f "$DATA/config/evsiu/updater/app-waits" ]; then echo "  Radarr and Sonarr: connected to AltMount; the updater connects them to the app later"; else ok "Radarr and Sonarr work with the app"; fi
fi
report_health

away_from_home

# the address other devices use: the one this computer reaches the internet from (Windows passes its own in)
ip=${EVSIU_HOST_IP:-$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -1)}
[ -n "$ip" ] || ip=$(hostname -I 2>/dev/null | awk '{print $1}')
port=$(envget APP_PORT)
cat <<EOF

  Open  http://${ip:-this-computer}:${port:-8095}  and pick your profile.
EOF
if [ "$later" = 1 ]; then
  echo "  Next, in the app: Settings > Setup. Add your Usenet provider, Usenet indexer and TMDB token there"
  echo "  (each row has the steps to get one). Titles play once all three are green."
elif [ "$indexer_missing" = 0 ]; then
  echo "  Everything is set up. Check Settings > Setup in the app: every row should be green."
else
  cat <<EOF
  One thing left: your Usenet INDEXER (e.g. NZBgeek) isn't added yet. Either run this installer again and
  paste its API key when asked, or add it by hand:
   1. Open http://${ip:-this-computer}:9696
   2. Indexers > Add Indexer > search your indexer's name > click it
   3. Paste the API key from your indexer's account page > Test > Save

  Then in the app: Settings > Setup. Every row should be green.
EOF
fi
cat <<EOF

  Updates install by themselves from new releases (Settings > Setup to turn off).
  Passwords for Jellyfin and the other tools: sudo grep PASSWORD $ENVF

EOF
