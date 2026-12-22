#!/usr/bin/env bash
# Audio and subtitle switching in the native player on an emulator (run by emulator-smoke.sh). Edison, 22 Dec 2026: neither worked on
# the Zidoo. The film has two sound tracks and two subtitle tracks inside it, the server's numbers are shifted by three separate
# subtitle files, and the whole-track subtitle address never answers. Picks go through the remote's Audio and Captions keys.
#
#   emulator-languages.sh <out-dir> <package>
set -u
OUT="$1"
PKG="$2"
HERE="$(cd "$(dirname "$0")" && pwd)"
PORT=4320
fail=0
note() { echo "$*" | tee -a "$OUT/summary.txt"; }
bad() { note "FAIL: $*"; fail=1; }
key() { adb shell input keyevent "$1"; sleep 1; }
log() { adb logcat -d -s EvsiuPlayer:I 2>/dev/null | tr -d '\r' | grep -oE '(audio|subtitles): .*'; }
state() { adb shell dumpsys media_session | tr -d '\r' | grep -A25 "$PKG" | grep -m1 -oE 'state=PlaybackState \{state=[^,]*'; }
# wait for a line in the player's log: <seconds> <pattern>
saw() { for _ in $(seq 1 "$1"); do log | grep -qE "$2" && return 0; sleep 1; done; return 1; }

W="$(mktemp -d)"
for l in EN ES; do
  : > "$W/$l.srt"
  for i in $(seq 0 59); do printf '%d\n00:%02d:%02d,000 --> 00:%02d:%02d,900\n%s LINE %d\n\n' $((i + 1)) $((i * 2 / 60)) $((i * 2 % 60)) $(((i * 2 + 1) / 60)) $(((i * 2 + 1) % 60)) "$l" "$i" >> "$W/$l.srt"; done
done
ffmpeg -nostdin -loglevel error -y -f lavfi -i "testsrc=size=640x360:rate=24:duration=120" -f lavfi -i "sine=440:duration=120" -f lavfi -i "sine=880:duration=120" -i "$W/EN.srt" -i "$W/ES.srt" \
  -map 0:v -map 1:a -map 2:a -map 3:s -map 4:s -c:v libx264 -preset ultrafast -pix_fmt yuv420p -g 48 -c:a aac -ac 2 -c:s srt \
  -metadata:s:a:0 language=eng -metadata:s:a:1 language=spa -metadata:s:s:0 language=eng -metadata:s:s:1 language=spa "$W/film.mkv" || { bad "the test film could not be made"; exit 1; }
node "$HERE/language-server.mjs" "$W/film.mkv" $PORT > "$OUT/languages-server.log" 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null; rm -rf "$W"' EXIT

H="http://10.0.2.2:$PORT"
SPEC='{"v":1,"url":"'$H'/film.mkv","protocol":"direct","itemId":"lang","titleId":"lang","title":"Two languages","playSessionId":"lang","durationSec":120,"startSec":0,"audioIndex":4,"subtitleIndex":-1,'
SPEC+='"audioTracks":[{"index":5,"label":"Spanish","language":"spa","codec":"aac"},{"index":4,"label":"English","language":"eng","codec":"aac"}],'
SPEC+='"subtitleTracks":[{"index":6,"label":"English","language":"eng","codec":"subrip","format":"vtt","url":"'$H'/whole/6.vtt"},{"index":7,"label":"Spanish","language":"spa","codec":"subrip","format":"vtt","url":"'$H'/whole/7.vtt"},{"index":0,"label":"French","language":"fre","codec":"subrip","format":"vtt","url":"'$H'/whole/0.vtt","cues":"/cues"}]}'

# the player is not open to other apps: start it as root (the emulator images allow it)
adb root > /dev/null 2>&1; sleep 3; adb wait-for-device
adb logcat -c
adb shell "am start -n $PKG/com.evsiu.cinema.tv.PlayerActivity --es spec '$SPEC'" > "$OUT/languages-start.txt" 2>&1
saw 30 'audio: now .* en ' || { bad "the two-language film did not start in English: $(tail -2 "$OUT/languages-start.txt" | tr '\n' ' ') $(log | tr '\n' '|')"; exit 1; }
sleep 3

# <what> <key to open the panel> <up or down key> <how often> <pattern the log must show>  (the panel opens on the track in use)
pick() {
  adb logcat -c
  key "$2"
  for _ in $(seq 1 "$4"); do key "$3"; done
  adb exec-out screencap -p > "$OUT/lang-$1-panel.png"
  key 23
  if saw 10 "$5"; then note "ok: $1: $(log | tr '\n' '|')"; else bad "$1: $(log | tr '\n' '|')"; fi
  adb exec-out screencap -p > "$OUT/lang-$1.png"
  # and the film goes on
  sleep 3
  case "$(state)" in *=3|*PLAYING*) ;; *) bad "$1: the film is not playing: $(state)";; esac
}
# the menu lists the sound in the server's order, Spanish above English here, not in the file's (the two
# sound effects come below them). One press past either end of a list must stay in it: Spanish is the first row here, French the last
pick audio-spanish 222 19 2 'audio: now .* es '
pick subtitles-english 175 20 1 'subtitles: first line'
pick subtitles-french-windows 175 20 3 'subtitles: first line'
pick audio-english 222 20 1 'audio: now .* en '
key 4; key 4; key 4
[ $fail = 0 ] && note "ok: audio and subtitles switch in the native player"
exit $fail
