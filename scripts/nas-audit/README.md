# NAS read-only audits (python, no node on the NAS)

Run on the NAS against its own BFF (127.0.0.1:8473). Python 3 stdlib only. Read-only: a play session per probe, closed with a stop report.

* `lib.py`    login (first non-kids profile) + tiny HTTP helper
* `bench.py`  python port of scripts/live-bench.mjs: first 60 guide channels + 10 sports channels, 2 workers, one start per 2.4 s;
              per channel POST /api/play -> master -> best rendition playlist -> the segment hls.js starts on (5 target durations behind the edge)
* `sig.py`    game-state vs channel-marker logger (app game/scoreboard endpoints, ESPN direct, channel playlist tags + PROGRAM-DATE-TIME), jsonl to ~/n6o (not /tmp: the NAS rebooted mid-study and /tmp was wiped)

Gotcha for the file bridge: `cd x && cmd &` backgrounds the whole list with the bridge's stdout, so the job never returns; use `(cd x; setsid nohup cmd >log 2>&1 </dev/null &)`.
Results: docs/notes/nas-audit-n6-2026-11-03.md
