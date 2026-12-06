#!/usr/bin/env bash
# Synthetic A/V sync clips: a white flash on the video and a 1 kHz beep on EVERY audio track at exactly the same instant,
# once every 2 s. A flash falls on frame ceil(2k * fps); the beep starts at that frame's own time, so a correct pipeline
# shows |beep - flash| = 0 (only sample/frame rounding). Variants cover the frame rates, codecs and timeline quirks that
# can move audio against video: non-zero start times, delayed audio, AAC priming, two languages.
#   tests/av-sync/clips.sh <out dir> [seconds=600]
set -euo pipefail
OUT=${1:?out dir}
DUR=${2:-600}
mkdir -p "$OUT"
FF="ffmpeg -hide_banner -loglevel error -y"

# video: black, one white frame (two at >= 50 fps) at ceil(2k*fps)/fps
vsrc() { # fps(rational) size
  local fps=$1 size=${2:-320x180}
  local s="ceil(floor(t/2)*2*(${fps}))"
  echo "color=c=black:s=${size}:r=${fps}:d=${DUR},drawbox=c=white:t=fill:enable='gte(n-${s},0)*lt(n-${s},2)'"
}
# audio: 40 ms 1 kHz beep starting at that frame's time (OFF shifts the clock when the track itself starts later)
asrc() { # fps(rational) channels [offset seconds]
  local fps=$1 ch=$2 off=${3:-0} e
  local f="(${fps})"
  # T = presentation time = t + off; s = time of the flash frame of the current 2 s period
  e="0.5*sin(2*PI*1000*(t+${off}))*gte(t+${off}-ceil(floor((t+${off})/2)*2*${f})/${f},0)*lt(t+${off}-ceil(floor((t+${off})/2)*2*${f})/${f},0.04)"
  local exprs=$e
  for ((i = 1; i < ch; i++)); do exprs="$exprs|$e"; done
  echo "aevalsrc=exprs='${exprs}':s=48000:d=${DUR}"
}

mk() { # name fps vcodec(+args) acodec(+args) channels container [extra]
  local name=$1 fps=$2 vc=$3 ac=$4 ch=$5 ext=$6
  shift 6
  echo "clip $name"
  # shellcheck disable=SC2086
  $FF -f lavfi -i "$(vsrc "$fps")" -f lavfi -i "$(asrc "$fps" "$ch")" -map 0:v -map 1:a $vc $ac "$@" "$OUT/$name.$ext"
}

H264="-c:v libx264 -preset ultrafast -g 48 -bf 2 -pix_fmt yuv420p"
HEVC="-c:v libx265 -preset ultrafast -x265-params log-level=error:keyint=48:bframes=3 -pix_fmt yuv420p -tag:v hvc1"
mk sync-23976-h264-ac3 24000/1001 "$H264" "-c:a ac3 -b:a 384k" 6 mkv
mk sync-24-hevc-eac3 24/1 "$HEVC" "-c:a eac3 -b:a 640k" 6 mkv
mk sync-25-h264-aac 25/1 "$H264" "-c:a aac -b:a 192k" 2 mp4
mk sync-2997-hevc-truehd 30000/1001 "$HEVC" "-c:a truehd -strict -2" 6 mkv
mk sync-5994-h264-dts 60000/1001 "$H264" "-c:a dca -strict -2" 6 mkv

# two audio languages (eng AC-3 5.1, jpn AAC stereo): the audio-language switch case
echo "clip sync-two-lang"
$FF -f lavfi -i "$(vsrc 24000/1001)" -f lavfi -i "$(asrc 24000/1001 6)" -f lavfi -i "$(asrc 24000/1001 2)" \
  -map 0:v -map 1:a -map 2:a $H264 -c:a:0 ac3 -b:a:0 384k -c:a:1 aac -b:a:1 160k \
  -metadata:s:a:0 language=eng -metadata:s:a:1 language=jpn "$OUT/sync-two-lang.mkv"

# audio track starts 0.5 s after the video (a remux with an audio delay): still in sync in presentation time
echo "clip sync-audio-late-start"
$FF -f lavfi -i "$(vsrc 24000/1001)" -itsoffset 0.5 -f lavfi -i "$(asrc 24000/1001 6 0.5)" \
  -map 0:v -map 1:a $H264 -c:a ac3 -b:a 384k "$OUT/sync-audio-late-start.mkv"

# MPEG-TS source: every stream starts at a non-zero timestamp (1.4 s and up), the classic start_time trap
echo "clip sync-ts-start-offset"
$FF -f lavfi -i "$(vsrc 30000/1001)" -f lavfi -i "$(asrc 30000/1001 2)" -map 0:v -map 1:a $H264 -c:a ac3 -b:a 192k \
  -output_ts_offset 10 -f mpegts "$OUT/sync-ts-start-offset.ts"

ls -la "$OUT"
