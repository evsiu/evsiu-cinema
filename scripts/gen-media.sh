#!/usr/bin/env bash
# Generates the tiny placeholder test reel used by MockSource (and the e2e tests):
#   web/src/assets/media/reel.mp4            direct-play H.264/AAC (60 s, 480x270)
#   web/src/assets/media/reel.webm           same reel as VP9/Opus (browsers without H.264, e.g. Playwright Chromium)
#   web/public/media/hls/{h264,vp9}/reel.m3u8  same reel as HLS (exercises hls.js)
#   web/src/assets/media/trickplay-0.jpg     Jellyfin-style trickplay sprite (10x6 tiles, 160x90, 1 s interval)
#   web/src/assets/media/reel.en.vtt / reel.es.vtt   subtitle tracks
# Segments baked into the picture: Intro 4-16 s, Credits 52-60 s (matches mock media segments).
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=web/src/assets/media          # imported by MockSource (inlined into the single-file demo)
HLS=web/public/media/hls          # served as static files (hls.js path)
mkdir -p "$OUT" "$HLS"
FONT=${FONT:-/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf}
DT="fontfile=$FONT:fontcolor=0xF5F1EA"
VF="drawtext=$DT:fontsize=22:x=32:y=28:text='evsiu Cinema  ·  test reel',\
drawtext=$DT:fontsize=64:x=(w-tw)/2:y=(h-th)/2:text='%{pts\:hms}',\
drawbox=x=0:y=ih-6:w=iw*t/60:h=6:color=0x4DA6B5:t=fill,\
drawtext=$DT:fontsize=28:fontcolor=0xE3B270:x=(w-tw)/2:y=h-70:text='INTRO':enable='between(t,4,16)',\
drawtext=$DT:fontsize=28:fontcolor=0xE3B270:x=(w-tw)/2:y=h-70:text='CREDITS':enable='between(t,52,60)'"
ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i "gradients=s=480x270:r=24:c0=0x13141A:c1=0x1B1C23:c2=0x24525A:c3=0x0E0F14:speed=0.01:d=60" \
  -f lavfi -i "sine=frequency=196:sample_rate=44100:d=60" \
  -vf "$VF" -c:v libx264 -profile:v main -pix_fmt yuv420p -preset veryslow -crf 34 -g 48 -keyint_min 48 -sc_threshold 0 \
  -c:a aac -b:a 24k -ac 1 -af "volume=0.05" -movflags +faststart -shortest "$OUT/reel.mp4"
# VP9/Opus WebM: Playwright's open-source Chromium has no H.264/AAC decoder, so tests (and Firefox/Tizen) use this one.
ffmpeg -hide_banner -loglevel error -y -i "$OUT/reel.mp4" -c:v libvpx-vp9 -b:v 0 -crf 45 -deadline good -cpu-used 4 -row-mt 1 -g 48 \
  -c:a libopus -b:a 24k -ac 1 "$OUT/reel.webm"
# HLS, two flavours: H.264 TS (Safari native / most TVs) and VP9+Opus fMP4 (hls.js on browsers without H.264).
mkdir -p "$HLS/h264" "$HLS/vp9"
ffmpeg -hide_banner -loglevel error -y -i "$OUT/reel.mp4" -c copy -f hls -hls_time 4 -hls_playlist_type vod \
  -hls_segment_filename "$HLS/h264/reel_%03d.ts" "$HLS/h264/reel.m3u8"
ffmpeg -hide_banner -loglevel error -y -i "$OUT/reel.webm" -c copy -f hls -hls_time 4 -hls_playlist_type vod -hls_segment_type fmp4 \
  -hls_fmp4_init_filename init.mp4 -hls_segment_filename "$HLS/vp9/reel_%03d.m4s" "$HLS/vp9/reel.m3u8"
ffmpeg -hide_banner -loglevel error -y -i "$OUT/reel.mp4" -vf "fps=1,scale=160:90,tile=10x6" -frames:v 1 -q:v 7 "$OUT/trickplay-0.jpg"
vtt() { # $1 lang file, $2.. lines
  local f=$1; shift; echo "WEBVTT" > "$f"; echo >> "$f"; local i=0
  for line in "$@"; do s=$((i*6+2)); e=$((s+4)); printf '%02d:%02d.000 --> %02d:%02d.000\n%s\n\n' $((s/60)) $((s%60)) $((e/60)) $((e%60)) "$line" >> "$f"; i=$((i+1)); done
}
vtt "$OUT/reel.en.vtt" "The meridian is longer than it looks." "Then we walk until it ends." "Keep the lantern low." "Do you hear the tide?" "It's turning." "We should go." "Not yet." "One more minute." "Ready?" "Ready."
vtt "$OUT/reel.es.vtt" "El meridiano es más largo de lo que parece." "Entonces caminamos hasta que termine." "Mantén la linterna baja." "¿Oyes la marea?" "Está cambiando." "Deberíamos irnos." "Todavía no." "Un minuto más." "¿Listo?" "Listo."
ls -la "$OUT" "$HLS"/* | grep -v total
