#!/usr/bin/env bash
# Smoke test of the Android TV app on an emulator (Google TV / Android TV system images), run by .github/workflows/tv-emulators.yml
# inside reactivecircus/android-emulator-runner. The live-fake BFF (tests/live-fake/run.ts) listens on the host's 127.0.0.1:4319,
# which the emulator reaches as 10.0.2.2:4319; the debug APK was built with EVSIU_DEFAULT_SERVER pointing there.
#
#   emulator-smoke.sh <debug.apk> <out-dir>
#
# Fails on: install refused, the app not on the TV launcher (LEANBACK_LAUNCHER), any crash of the app, the server screen not
# leaving after Connect, the web app not reaching the profile picker. Everything else (screenshots, the Install-unknown-apps
# screen, a native play) is recorded for a person to look at.
set -u
APK="$1"
OUT="$2"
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
# The Google TV image's own launcher (launcherx) can raise "Choose an account" a few minutes after boot (no Google account on an
# emulator), over whatever is in front. That is the emulator, not the app: press Back until it is gone, then bring the app back.
# (11 Dec 2026: four runs in a row failed on it while the app itself was fine.)
dismiss_account_screen() {
  local n=0
  while [ $n -lt 4 ] && screen_text | grep -qE "Choose an account|Add account|Sign in to your Google"; do
    [ $n -eq 0 ] && note "note: the Google TV launcher's account screen was up (emulator, not the app): dismissing it"
    adb shell input keyevent 4; sleep 2; n=$((n + 1))
  done
  [ $n -gt 0 ] && { adb shell am start -W -n $PKG/com.evsiu.cinema.tv.MainActivity > /dev/null; sleep 3; }
  return 0
}
top_activity() { adb shell dumpsys activity activities | grep -m1 -E 'topResumedActivity|mResumedActivity' | grep -oE '[a-zA-Z.]+/[a-zA-Z.]+' | head -1; }

note "device: $(adb shell getprop ro.product.model | tr -d '\r') / Android $(adb shell getprop ro.build.version.release | tr -d '\r') (API $(adb shell getprop ro.build.version.sdk | tr -d '\r'))"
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
adb shell input keyevent 3; sleep 4; dismiss_account_screen   # let the launcher raise its account screen now, not over the app
adb shell am start -W -n $PKG/com.evsiu.cinema.tv.MainActivity > /dev/null
sleep 6
alive
dismiss_account_screen
shot 1-setup
adb shell input keyevent 66   # Enter in the address field = Connect
sleep 12
alive
dismiss_account_screen
shot 2-after-connect
top=$(adb shell dumpsys activity activities | grep -m1 -E 'topResumedActivity|mResumedActivity' | tr -d '\r')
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
if grep -qiE "who.s watching|profile" "$OUT/ui.xml"; then note "ok: profile picker on screen"; else note "FAIL: no profile picker in the WebView"; fail=1; fi

# D-pad: pick the first profile, move around Home
dismiss_account_screen
adb shell input keyevent 23; sleep 4
# the fixture's Edison profile has the test password 1234 (tests/live-fake): the sign-in sheet takes it from the remote keyboard
if screen_text | grep -q "Sign in"; then adb shell input text 1234; adb shell input keyevent 66; sleep 6; fi
shot 4-home
note "home screen text: $(screen_text)"
for k in 20 20 22 22 22 19; do adb shell input keyevent $k; sleep 0.7; done
shot 5-home-dpad

# a native play through the app's own deep link (core/VoiceLink.kt): the fake library's 60 s reel
adb shell am start -a android.intent.action.VIEW -d "evsiu://play?q=Quiet%20Harbor" $PKG > /dev/null
for i in $(seq 1 30); do case "$(top_activity)" in *PlayerActivity*) break;; esac; sleep 1; done
sleep 4
shot 6-play
note "after the play link: $(top_activity) | $(screen_text)"
adb shell input keyevent 20; sleep 1; shot 7-play-bar
adb shell input keyevent 4; sleep 3
adb shell input keyevent 4; sleep 3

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
