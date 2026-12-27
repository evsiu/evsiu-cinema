#!/usr/bin/env bash
# Smoke test of the Android TV app on an emulator (Google TV / Android TV system images), run by .github/workflows/tv-emulators.yml
# inside reactivecircus/android-emulator-runner. The live-fake BFF (tests/live-fake/run.ts) listens on the host's 127.0.0.1:4319,
# which the emulator reaches as 10.0.2.2:4319; the debug APK was built with EVSIU_DEFAULT_SERVER pointing there.
#
#   emulator-smoke.sh <debug.apk> <out-dir> [standard|gecko]     (gecko = the Zidoo's build: the page runs in GeckoView)
#
# Fails on: install refused, the app not on the TV launcher (LEANBACK_LAUNCHER), any crash of the app, the server screen not
# leaving after Connect, the web app not reaching the profile picker. Everything else (screenshots, the Install-unknown-apps
# screen, a native play) is recorded for a person to look at.
set -u
APK="$1"
OUT="$2"
FLAVOR="${3:-standard}"
PKG=com.evsiu.cinema.tv.debug
mkdir -p "$OUT"
fail=0
shot() { adb exec-out screencap -p > "$OUT/$1.png" || true; }
note() { echo "$*" | tee -a "$OUT/summary.txt"; }
# the emulator itself can die (seen on the Google TV image): stop at once instead of every adb call failing or hanging
alive() { [ "$(timeout 10 adb get-state 2>/dev/null)" = device ] || { note "FAIL: the emulator went away (its process died, not the app)"; adb logcat -d > "$OUT/logcat.txt" 2>/dev/null; exit 1; }; }
crashed() { adb logcat -d -b crash 2>/dev/null | grep -q "$PKG"; }
# what the screen says (the WebView's accessibility text), for the run's annotations: screenshots are artifacts only
screen_text() {
  adb shell uiautomator dump /sdcard/ui.xml > /dev/null 2>&1
  adb shell cat /sdcard/ui.xml 2>/dev/null | grep -oE '(text|content-desc)="[^"]+"' | sed -E 's/^[a-z-]+="//; s/"$//' | awk 'length > 1' | head -40 | tr '\n' '|' | cut -c1-600
}
# The Google TV image's own launcher (com.google.android.apps.tv.launcherx) has no Google account on an emulator, so its Home is a
# "Choose an account" screen, and it comes back to the front by itself (seen 11 Dec 2026: before Connect, after Connect, on Home).
# That is the emulator, not the app. So: mark setup as done, take that launcher out of the way (the LEANBACK_LAUNCHER check is a
# package query and does not need it), and if anything still covers the app, press Back and bring the app to the front again.
LAUNCHERX=com.google.android.apps.tv.launcherx
quiet_google_tv_launcher() {
  adb shell pm list packages | grep -q "$LAUNCHERX" || return 0
  adb shell settings put secure user_setup_complete 1 > /dev/null 2>&1
  adb shell settings put global device_provisioned 1 > /dev/null 2>&1
  adb shell settings put secure tv_user_setup_complete 1 > /dev/null 2>&1
  if adb shell pm disable-user --user 0 "$LAUNCHERX" 2>&1 | grep -q "new state: disabled"; then
    note "note: Google TV's own launcher switched off for the test (its account screen covers apps on an emulator)"
  else
    note "note: could not switch off Google TV's launcher; dismissing its account screen instead"
  fi
  adb shell am force-stop "$LAUNCHERX" > /dev/null 2>&1
  # with no launcher left Android opens its own empty stand-in (FallbackHome), sometimes seconds later and then on top of the app:
  # call for Home now and let it arrive before the app starts
  adb shell input keyevent 3; sleep 4
  return 0
}
# (with the launcher off, Android puts its empty stand-in home, FallbackHome, on top at a moment of its own choosing)
covered() { top_activity | grep -qE "$LAUNCHERX|FallbackHome" || screen_text | grep -qE "Choose an account|Add account|Sign in to your Google"; }
dismiss_account_screen() {
  local n=0
  while [ $n -lt 4 ] && covered; do
    [ $n -eq 0 ] && note "note: the emulator's own home or account screen was in front (emulator, not the app): dismissing it"
    adb shell input keyevent 4; sleep 1
    adb shell am force-stop "$LAUNCHERX" > /dev/null 2>&1
    adb shell am start -W -n $PKG/com.evsiu.cinema.tv.MainActivity > /dev/null; sleep 3
    n=$((n + 1))
  done
  return 0
}
top_activity() { adb shell dumpsys activity activities | grep -m1 -E 'topResumedActivity|mResumedActivity' | grep -oE '[a-zA-Z.]+/[a-zA-Z.]+' | head -1; }

note "device: $(adb shell getprop ro.product.model | tr -d '\r') / Android $(adb shell getprop ro.build.version.release | tr -d '\r') (API $(adb shell getprop ro.build.version.sdk | tr -d '\r'))"
note "webview: $(adb shell dumpsys webviewupdate 2>/dev/null | tr -d '\r' | grep -m1 -iE 'Current WebView package' | sed -E 's/^ *//')"
note "features: $(adb shell pm list features | tr -d '\r' | grep -E 'leanback|google.android.tv|software.live_tv' | tr '\n' ' ')"
adb logcat -c || true

if ! adb install -r -g "$APK" > "$OUT/install.txt" 2>&1; then note "FAIL install: $(cat "$OUT/install.txt")"; exit 1; fi
note "installed: $(adb shell dumpsys package $PKG | grep -m1 versionName | tr -d '\r ')"

if adb shell cmd package query-activities -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER | grep -q "$PKG"; then
  note "ok: on the TV launcher (LEANBACK_LAUNCHER)"
else
  note "FAIL: not on the TV launcher"; fail=1
fi

# first run: the server screen, pre-filled with http://10.0.2.2:4319 (EVSIU_DEFAULT_SERVER)
quiet_google_tv_launcher
adb shell am start -W -n $PKG/com.evsiu.cinema.tv.MainActivity > /dev/null
sleep 6
alive
dismiss_account_screen
shot 1-setup
# Enter in the address field = Connect. With Android's on-screen keyboard open, Enter presses that keyboard's first key instead ("q"
# lands in the address, 22 Dec). The letter is the only sure sign: "mInputShown" is true on the phone image with no keyboard on
# screen, and Back then leaves the app. So: one Back only after a letter came in, take it out, press again.
adb shell input keyevent 66; sleep 2
for i in 1 2; do
  screen_text | grep -qE ':4319[a-z]' || break
  note "note: the on-screen keyboard took the Enter key; closing it and pressing again"
  adb shell input keyevent 4; sleep 1
  adb shell input keyevent 123; adb shell input keyevent 67
  adb shell input keyevent 66; sleep 2
done
sleep 10
alive
dismiss_account_screen
shot 2-after-connect
# (the stand-in home can come up between the line above and this look: bring the app back and look again, a few times)
for i in 1 2 3; do
  top=$(adb shell dumpsys activity activities | grep -m1 -E 'topResumedActivity|mResumedActivity' | tr -d '\r')
  case "$top" in *FallbackHome*|*"$LAUNCHERX"*) dismiss_account_screen;; *) break;; esac
done
note "top after connect: $top"
case "$top" in *MainActivity*) note "ok: connected, the web app is showing";; *) note "FAIL: still not in the web app"; fail=1;; esac

# the web app in the WebView: wait for the profile picker (the WebView's console reaches logcat as chromium lines)
for i in $(seq 1 20); do
  dismiss_account_screen
  adb shell uiautomator dump /sdcard/ui.xml > /dev/null 2>&1
  adb shell cat /sdcard/ui.xml > "$OUT/ui.xml" 2>/dev/null
  grep -qiE "who.s watching|profile" "$OUT/ui.xml" && break
  sleep 2
done
shot 3-profiles
if grep -qiE "who.s watching|profile" "$OUT/ui.xml"; then note "ok: profile picker on screen"; else note "FAIL: no profile picker in the page"; fail=1; fi

# D-pad: pick the first profile, move around Home
dismiss_account_screen
adb shell input keyevent 23; sleep 4
# the fixture's Edison profile has the test password 1234 (tests/live-fake): the sign-in sheet takes it from the remote keyboard
if screen_text | grep -q "Sign in"; then adb shell input text 1234; adb shell input keyevent 66; sleep 6; fi
shot 4-home
note "home screen text: $(screen_text)"
if [ "$FLAVOR" = standard ]; then # the Zidoo's build plays banner trailers in the page itself
# the Home banner's native trailer preview (PreviewLayer, "pv:1"): a SurfaceView behind the see-through page. Edison's Fire TV
# (11 Dec 2026) reported the banner going dark while the app's own report said frames were rendered: the picture must SHOW.
# Raw frames of the banner's right side while it plays: dark + still = the picture is hidden behind the page.
# The runner switches animations off (disable-animations), which the WebView reports as prefers-reduced-motion, and previews
# don't play then: animations back on for this part, and the page reloads (pv_view) so it sees that.
for k in window_animation_scale transition_animation_scale animator_duration_scale; do adb shell settings put global $k 1; done
adb logcat -c || true
adb shell am start -n $PKG/com.evsiu.cinema.tv.MainActivity --es pv_view surface > /dev/null
sleep 16
for n in 1 2 3; do adb exec-out screencap > "$OUT/hero-$n.raw" 2>/dev/null; sleep 1.2; done
shot 4b-home-preview
note "home banner while the preview plays: $(python3 "$(dirname "$0")/hero-look.py" "$OUT"/hero-1.raw "$OUT"/hero-2.raw "$OUT"/hero-3.raw 2>&1)"
note "surface layers: $(adb shell dumpsys SurfaceFlinger --list 2>/dev/null | tr -d '\r' | grep -iE 'SurfaceView|TextureView' | tr '\n' '|' | cut -c1-400)"
note "preview log: $(adb logcat -d -s EvsiuPv:I 2>/dev/null | tr -d '\r' | grep EvsiuPv | tail -6 | sed -E 's/^.*EvsiuPv *: //' | tr '\n' '|' | cut -c1-900)"
note "server previews: $(curl -fs http://127.0.0.1:4319/__fake/previews 2>/dev/null | cut -c1-500)"
adb shell dumpsys SurfaceFlinger > "$OUT/surfaceflinger.txt" 2>/dev/null || true
note "composition: $(grep -E 'SurfaceView|MainActivity' "$OUT/surfaceflinger.txt" | grep -iE 'CLIENT|DEVICE|composition|z=' | head -8 | tr -d '\r' | tr '\n' '|' | cut -c1-700)"
# the same banner on a TextureView (inside the view tree, under the WebView), then both views with the see-through page's
# dark colour-scheme dropped (pv_css=normal): which of these shows the picture says where it is hidden
probe() { # <name> <am extras...>
  local name=$1; shift
  adb logcat -c || true
  adb shell am start -n $PKG/com.evsiu.cinema.tv.MainActivity "$@" > /dev/null
  sleep 16
  for n in 1 2 3; do adb exec-out screencap > "$OUT/$name-$n.raw" 2>/dev/null; sleep 1.2; done
  shot "4-$name"
  note "banner [$name]: $(python3 "$(dirname "$0")/hero-look.py" "$OUT/$name-1.raw" "$OUT/$name-2.raw" "$OUT/$name-3.raw" 2>&1) | $(adb logcat -d -s EvsiuPv:I 2>/dev/null | tr -d '\r' | grep EvsiuPv | grep -E 'start|frame|error' | tail -3 | sed -E 's/^.*EvsiuPv *: //' | cut -c1-60 | tr '\n' ' ')"
}
probe texture --es pv_view texture
adb logcat -c || true
adb shell am start -n $PKG/com.evsiu.cinema.tv.MainActivity --es pv_dump 1 > /dev/null
sleep 3
note "banner layers [texture]: $(adb logcat -d -s EvsiuPv:I 2>/dev/null | tr -d '\r' | grep "dump" | tail -1 | sed -E 's/^.*EvsiuPv *: //' | cut -c1-1500)"
probe surface --es pv_view surface
adb shell am start -n $PKG/com.evsiu.cinema.tv.MainActivity --es pv_view surface > /dev/null
sleep 6
for k in window_animation_scale transition_animation_scale animator_duration_scale; do adb shell settings put global $k 0; done
fi
for k in 20 20 22 22 22 19; do adb shell input keyevent $k; sleep 0.7; done
shot 5-home-dpad
# Menu on a tile opens its list. GeckoView never hands that key to the page, so the Zidoo's build passes it on itself (MainActivity)
if [ "$FLAVOR" = gecko ]; then
  # words a tile's list has, whichever kind is lit: a film's, a brand's, a season's. The page behind has some of them too, so only
  # words that were not on screen before the press count
  list_words() {
    local t
    for t in 1 2 3; do adb shell "rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml" 2>&1 | grep -q dumped && break; done
    adb shell cat /sdcard/ui.xml 2>/dev/null | grep -oE '"(Go to (movie|show)|Remove from Continue Watching|All collections|Open )[^"]*"' | sort -u
  }
  menu=""
  for i in 1 2 3 4 5 6; do
    list_words > "$OUT/menu-before.txt"
    adb shell input keyevent 82; sleep 2
    list_words > "$OUT/menu-after.txt"
    menu=$(comm -13 "$OUT/menu-before.txt" "$OUT/menu-after.txt" | tr '\n' ' ')
    [ -n "$menu" ] && break
    adb shell input keyevent 20; sleep 1
  done
  shot 5b-menu
  if [ -n "$menu" ]; then note "ok: Menu opens a tile's list: $menu"; adb shell input keyevent 4; sleep 1; else note "FAIL: Menu opened nothing on a tile: $(screen_text)"; fail=1; fi
fi

# a native play through the app's own deep link (core/VoiceLink.kt): the fake library's 60 s reel
adb shell am start -a android.intent.action.VIEW -d "evsiu://play?q=Quiet%20Harbor" $PKG > /dev/null
for i in $(seq 1 30); do case "$(top_activity)" in *PlayerActivity*) break;; esac; sleep 1; done
sleep 4
shot 6-play
note "after the play link: $(top_activity) | $(screen_text)"
adb shell input keyevent 20; sleep 1; shot 7-play-bar
adb shell input keyevent 4; sleep 3
adb shell input keyevent 4; sleep 3
# leaving the player: the app looks at its page 6 s after the player closes and 20 s after a load. The answer must arrive (the page's
# Content-Security-Policy refused it on the Zidoo's build until 22 Dec 2026) and a page that works must never be reloaded
if [ "$FLAVOR" = gecko ]; then
  sleep 24
  shot 7b-after-play
  seen=$(adb logcat -d -s EvsiuPage:I 2>/dev/null | tr -d '\r' | grep -oE '(check|rescue): .*' | sort | uniq -c | tr -s ' ' | tr '\n' '|')
  case "$seen" in
    *rescue:*|*"check: unknown"*) note "FAIL: the app misread its page: $seen"; fail=1;;
    *"check: fine"*) note "ok: the app and its page hear each other: $seen";;
    *) note "FAIL: the page check never ran: $seen"; fail=1;;
  esac
  note "screen after the player: $(screen_text)"
  # the engine's page process dies (low memory): the app comes back on the page that was open, not on Home
  # (ps shows other apps' and isolated processes to root only)
  adb root > /dev/null 2>&1; sleep 4; adb wait-for-device
  procs=$(adb shell ps -A -o PID,RSS,ARGS | tr -d '\r' | grep "$PKG:")
  # several "sandboxed_tab" processes run (bridge.js has its own, spares wait empty): the page's is the one with the most memory
  tab=$(echo "$procs" | grep -E ':[a-z_]*tab' | sort -k2,2nr | awk 'NR==1 {print $1}')
  if [ -n "$tab" ] && adb shell kill -9 "$tab"; then
    sleep 27; shot 7c-after-kill
    back=$(adb logcat -d -s EvsiuPage:I 2>/dev/null | tr -d '\r' | grep -oE 'restore: .*' | tail -1)
    if [ -n "$back" ] && [ -n "$(top_activity | grep MainActivity)" ]; then note "ok: the page came back after its process was killed ($back): $(screen_text)"; else note "FAIL: nothing came back after the page's process was killed: $(top_activity) | $(screen_text)"; fail=1; fi
  else
    note "warn: could not kill the page's process on this image: $(echo "$procs" | tr '\n' '|')"
  fi
fi

# where you stopped is kept even when the page hears nothing from the player (the Zidoo's build of 22 Dec 2026 lost every place): the fake
# server throws the page's reports away, so only the app's own copy (SpotSender.kt) can save it; the next play must start there
if [ "$FLAVOR" = gecko ]; then adb shell am start -n $PKG/com.evsiu.cinema.tv.MainActivity > /dev/null; sleep 6; fi
place() { curl -fs http://127.0.0.1:4319/__fake/place | python3 -c "
import json,sys
d=json.load(sys.stdin); r=[x for x in d['rows'] if x['key']=='movie:tmdb:900033']
print($1)" 2>/dev/null; }
play_harbor() {
  adb shell am start -a android.intent.action.VIEW -d "evsiu://play/tmdb-movie-900033" $PKG > /dev/null
  for i in $(seq 1 40); do case "$(top_activity)" in *PlayerActivity*) break;; esac; sleep 1; done
}
curl -fs -X POST "http://127.0.0.1:4319/__fake/progress/reset?item=$(curl -fs http://127.0.0.1:4319/__fake/harbor | grep -oE '"itemId":"[^"]+"' | cut -d'"' -f4)&tmdb=900033" > /dev/null
curl -fs -X POST "http://127.0.0.1:4319/__fake/deaf?on=1" > /dev/null
play_harbor; sleep 22
adb shell input keyevent 4; sleep 1
case "$(top_activity)" in *PlayerActivity*) adb shell input keyevent 4;; esac
sleep 8
kept=$(place "round(r[0]['positionSec']) if r else 0")
if [ "${kept:-0}" -ge 8 ]; then note "ok: with a deaf page the app itself saved the place: ${kept} s ($(place "d['reports']"))"; else note "FAIL: with a deaf page the place was lost (${kept:-none}; $(place "d['reports']")): $(top_activity)"; fail=1; fi
play_harbor; sleep 5; shot 7d-resumed
from=$(place "round(d['lastStartSec'])")
if [ "${from:-0}" -ge 4 ]; then note "ok: the next play started at ${from} s"; else note "FAIL: the next play started at ${from:-?} s, saved was ${kept:-none} s"; fail=1; fi
adb shell input keyevent 4; sleep 1
case "$(top_activity)" in *PlayerActivity*) adb shell input keyevent 4;; esac
sleep 2
curl -fs -X POST "http://127.0.0.1:4319/__fake/deaf?on=0" > /dev/null

# the next episode's sound may only open once the last one's is closed (26 Dec 2026, core/SoundStreams.kt): HDMI carries one Dolby stream
adb logcat -c || true
sounds() { adb logcat -d -s EvsiuPlayer:I 2>/dev/null | tr -d '\r' | grep -oE 'sound: opened, [0-9]+ of another player'; }
adb shell am start -a android.intent.action.VIEW -d "evsiu://play?q=low%20tide%20season%201%20episode%201" $PKG > /dev/null
for i in $(seq 1 40); do [ -n "$(sounds)" ] && break; sleep 1; done
sleep 5
before=$(sounds | wc -l)
adb shell input keyevent 87
for i in $(seq 1 40); do [ "$(sounds | wc -l)" -gt "$before" ] && break; sleep 1; done
sleep 2; shot 7d-next-episode
if [ "$before" -eq 0 ] || [ "$(sounds | wc -l)" -le "$before" ]; then note "FAIL: no next episode with sound to look at ($(sounds | tr '\n' '|')): $(top_activity) | $(screen_text)"; fail=1
elif sounds | grep -qv ', 0 of'; then note "FAIL: the next episode's sound opened over the last one's: $(sounds | tr '\n' '|')"; fail=1
else note "ok: the next episode's sound opened after the last one's had closed"; fi
adb shell input keyevent 4; sleep 1
case "$(top_activity)" in *PlayerActivity*) adb shell input keyevent 4;; esac
sleep 2

# audio and subtitle switching in the native player, with a two-language film
bash "$(dirname "$0")/emulator-languages.sh" "$OUT" "$PKG" || fail=1

# the server is away when the app opens (every server update restarts it): the app says so and opens the page by itself once it is back.
# The runner's firewall refuses the connection, like a stopped server does (the emulator's 10.0.2.2 is the runner's 127.0.0.1).
BLOCK="INPUT -i lo -p tcp --dport 4319 -j REJECT --reject-with tcp-reset"
adb shell am force-stop $PKG
if sudo -n iptables -I $BLOCK > "$OUT/iptables.txt" 2>&1; then
  adb logcat -c || true
  adb shell am start -W -n $PKG/com.evsiu.cinema.tv.MainActivity > /dev/null; sleep 12
  shot 7d-server-away; away=$(screen_text)
  sudo -n iptables -D $BLOCK
  sleep 36
  shot 7e-server-back
  log=$(adb logcat -d -s EvsiuPage:I 2>/dev/null | tr -d '\r' | grep -oE '(server is back|check: .*|rescue: .*)' | sort | uniq -c | tr -s ' ' | tr '\n' '|')
  case "$away" in *"reach your evsiu Media server"*) note "ok: the app says that the server is away";; *) note "FAIL: no word about the server being away: $away"; fail=1;; esac
  case "$log" in *"server is back"*"check: fine"*|*"check: fine"*"server is back"*) note "ok: the page opened by itself once the server was back: $log";; *) note "FAIL: the app did not come back by itself: $log | $(screen_text)"; fail=1;; esac
else
  note "warn: this machine has no firewall to stop the server with: $(head -c 200 "$OUT/iptables.txt")"
fi

# the server takes the connection but never answers (a friend's PC, 26 Dec 2026: the TV stayed black): a stopped process does just that
hung=$(ss -ltnpH 'sport = :4319' | grep -oE 'pid=[0-9]+' | head -1 | cut -d= -f2)
adb shell am force-stop $PKG
if [ -n "$hung" ] && kill -STOP "$hung"; then
  adb logcat -c || true
  adb shell am start -W -n $PKG/com.evsiu.cinema.tv.MainActivity > /dev/null; sleep 22
  shot 7f-server-hung; away=$(screen_text)
  kill -CONT "$hung"
  sleep 36
  shot 7g-server-answers
  log=$(adb logcat -d -s EvsiuPage:I 2>/dev/null | tr -d '\r' | grep -oE '(server is (back|silent)|check: .*|rescue: .*)' | sort | uniq -c | tr -s ' ' | tr '\n' '|')
  case "$away" in *"reach your evsiu Media server"*) note "ok: the app says that a hung server doesn't answer";; *) note "FAIL: a hung server left the screen without a word: $away | $log"; fail=1;; esac
  case "$log" in *"check: fine"*"server is back"*) note "ok: the page opened by itself once the hung server answered: $log";; *) note "FAIL: the app did not come back from a hung server: $log | $(screen_text)"; fail=1;; esac
else
  note "warn: could not find the server's process to stop it"
fi

# the "Install unknown apps" switch the self-updater sends people to (Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES)
if adb shell am start -W -a android.settings.MANAGE_UNKNOWN_APP_SOURCES -d "package:$PKG" 2>&1 | grep -q "Error"; then
  note "warn: this image has no per-app Install-unknown-apps screen (the updater falls back to Security / Settings)"
else
  sleep 3; shot 8-unknown-sources; note "ok: Install-unknown-apps screen opens"
fi
adb shell input keyevent 4

adb logcat -d > "$OUT/logcat.txt" 2>/dev/null || true
grep -E "chromium|Console|evsiu|ExoPlayer|MediaCodec.*error|AndroidRuntime" "$OUT/logcat.txt" | tail -400 > "$OUT/logcat-app.txt" || true
if crashed; then note "FAIL: the app crashed"; adb logcat -d -b crash > "$OUT/crash.txt"; fail=1; else note "ok: no crash"; fi
exit $fail
