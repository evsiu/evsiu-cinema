#!/usr/bin/env bash
# Really freeze the installed app, the way a friend's server froze on 26 Dec 2026 (alive, taking connections, answering nobody), and see
# it come back without anybody touching it, with the place it was stuck written down.
#   sudo tests/install-e2e/freeze.sh [container, default evsiu-cinema]
set -uo pipefail
C=${1:-evsiu-cinema}
bad=0
ok() { echo "  ✓ $*"; }
no() { echo "  ✗ $*"; bad=1; }
healthy() { docker exec "$C" sh -c 'wget -T 4 -qO- "http://127.0.0.1:$PORT/healthz"' 2>/dev/null | grep -q '"ok":true'; }
healthy || { echo "  ✗ the app doesn't answer to begin with"; exit 1; }
n=$(docker inspect -f '{{.RestartCount}}' "$C") since=$(date -u +%Y-%m-%dT%H:%M:%SZ)

# an endless loop on the app's own main thread, put there through Node's debugger (USR1 opens it, inside the container only)
docker exec -i "$C" sh -s <<'IN'
pid=$(pidof node | tr ' ' '\n' | sort -n | head -1)
kill -USR1 "$pid"; sleep 2
node -e '
fetch("http://127.0.0.1:9229/json").then((r) => r.json()).then(([t]) => {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  ws.onopen = () => { ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "setTimeout(function frozenOnPurpose() { for (;;); }, 200)" } })); };
  ws.onmessage = () => process.exit(0);
}).catch((e) => { console.error(e); process.exit(1); });'
IN
sleep 3
healthy && no "the app still answers: it was never frozen" || ok "the app is frozen"

t=$(date +%s) back=
while [ $(($(date +%s) - t)) -lt 300 ]; do
  [ "$(docker inspect -f '{{.RestartCount}}' "$C")" -gt "$n" ] && healthy && { back=$(($(date +%s) - t)); break; }
  sleep 3
done
if [ -n "$back" ]; then ok "it came back by itself after $back s"; else no "it never came back"; fi
log=$(docker logs --since "$since" "$C" 2>&1)
grep -q 'the server is stuck: restarting it' <<<"$log" && grep -q frozenOnPurpose <<<"$log" && ok "the log names what it was stuck on" || no "the log doesn't say what it was stuck on"
grep -q 'the last run was stuck and restarted itself' <<<"$log" && ok "the next start reports it" || no "the next start doesn't report it (is the state folder writable?)"
[ $bad = 0 ] || tail -20 <<<"$log" | cut -c1-600
exit $bad
