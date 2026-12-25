#!/usr/bin/env bash
# Running the install line again, now with accounts: keys and data are kept, and a password full of symbols reaches the
# app exactly as typed. After check.sh:  sudo tests/install-e2e/rerun.sh [/opt/evsiu]
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
DIR=${1:-/opt/evsiu}
W=$(mktemp -d)
PW="p\$HOME '#1 \${x\"&|"
ip=$(hostname -I | awk '{print $1}')
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$W/k" -out "$W/c" -days 2 -subj /CN=nntp.test 2>/dev/null
cat "$W/k" "$W/c" > "$W/pem"
python3 "$HERE/nntp.py" 15563 friend "$PW" "$W/pem" & srv=$!
trap 'kill $srv; rm -rf "$W"' EXIT
before=$(grep -E '^(RADARR_API_KEY|JELLYFIN_ADMIN_PASSWORD|ALTMOUNT_JWT_SECRET)=' "$DIR/deploy/home/.env" | sha256sum)
sleep 1
"$HERE/answer.py" --timeout 1500 --log "$W/log" 'Set them up now=>y' 'Which provider=>other' "Server address=>https://$ip:15563/" \
  'User name=>friend' "Password=>$PW" 'TMDB=>' -- bash "$DIR/deploy/home/install.sh"
grep -q 'Usenet provider: signed in' "$W/log" && echo "  ✓ the installer signed in with the password as typed"
[ "$before" = "$(grep -E '^(RADARR_API_KEY|JELLYFIN_ADMIN_PASSWORD|ALTMOUNT_JWT_SECRET)=' "$DIR/deploy/home/.env" | sha256sum)" ] && echo "  ✓ keys and passwords kept"
[ "$(docker exec evsiu-cinema printenv NNTP_PASS)" = "$PW" ] && echo "  ✓ the app has the password as typed"
grep -qF 'p$HOME' "$(grep ^EVSIU_DATA= "$DIR/deploy/home/.env" | cut -d= -f2)/config/altmount/config.yaml" && echo "  ✓ so does AltMount"
