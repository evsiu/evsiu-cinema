// A server whose main thread is stuck answers nobody, and nothing notices: the process is alive, so Docker calls it "Up" (unhealthy)
// and never restarts it. A friend's server stood like that for nine hours on 26 Dec 2026, and the log just stopped, without a cause.
//
// A worker thread watches for the main thread's heartbeat. When none came for a while it asks Node's debugger where the main thread is
// (that works in the middle of an endless loop), writes the place to the log and to <state>/hang.json, and ends the process; the
// container's restart policy starts it again. HANG_WATCH_S sets the wait in seconds, 0 turns it off.
//
// The same worker also asks the app's own /healthz: a server that still beats but has answered nobody for five minutes is as useless as a
// stuck one. It only counts once the app has answered before, so a slow start is never cut short.
//
// And it sees whether any file work still gets done: Node reads files and looks up names on a few threads, and storage that hangs can hold
// all of them. Pages, pictures and services are then dead while /healthz still answers.
import { existsSync, readFileSync, renameSync, stat } from 'node:fs';
import { Worker } from 'node:worker_threads';

export const HANG_WAIT_S = 90;
export const MUTE_WAIT_S = 300;

export interface HangReport { at: string; silentSec: number; stack: string[] }

// plain JS handed to the worker as text: the server ships as one bundled file, so there is no second file to point a Worker at.
// It counts its own ticks, not the clock: after a PC's sleep both threads were away equally long, and nothing is stuck.
const WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const { writeFileSync, writeSync } = require('node:fs');
const beat = new Int32Array(workerData.beat);
const kill = () => process.kill(process.pid, 'SIGKILL');
let last = -1, silent = 0, ending = false, files = -1, held = 0;
const end = (stack) => {
  if (ending) return;
  ending = true;
  const r = { at: new Date().toISOString(), silentSec: Math.round(silent * workerData.tickMs / 1000), stack };
  // the kill must not wait for a disk or a log pipe that is itself what hangs
  setTimeout(kill, 1500);
  const io = new (require('node:worker_threads').Worker)(
    "const { workerData: d, parentPort } = require('node:worker_threads'); const fs = require('node:fs');" +
    "try { fs.writeSync(2, d.line); } catch {} try { if (d.file) fs.writeFileSync(d.file, d.json); } catch {} parentPort.postMessage(1);",
    { eval: true, workerData: { file: workerData.file, json: JSON.stringify(r), line: JSON.stringify({ level: 60, time: Date.now(), pid: process.pid, ...r, msg: 'the server is stuck: restarting it' }) + '\\n' } });
  io.on('message', kill);
  io.on('error', kill);
};
const where = () => {
  // stuck outside JavaScript (a disk, a lock) the debugger gets no answer either
  setTimeout(() => end(['not in JavaScript: waiting for the system (a disk, a lock)']), 5000);
  try {
    const { Session } = require('node:inspector');
    const s = new Session();
    s.connectToMainThread();
    const files = new Map();
    s.on('Debugger.scriptParsed', (m) => files.set(m.params.scriptId, m.params.url));
    s.on('Debugger.paused', (m) => end(m.params.callFrames.slice(0, 25).map((f) => (f.functionName || '(anonymous)') + ' ' + (f.url || files.get(f.location.scriptId) || '') + ':' + (f.location.lineNumber + 1) + ':' + ((f.location.columnNumber || 0) + 1))));
    s.post('Debugger.enable');
    s.post('Debugger.pause');
  } catch (e) { end(['no stack: ' + (e && e.message || e)]); }
};
if (workerData.url) {
  const http = require('node:http');
  let answered = false, mute = 0;
  const ask = () => {
    let over = false;
    const done = (ok) => {
      if (over) return;
      over = true;
      req.destroy();
      if (ok) { answered = true; mute = 0; }
      else if (answered && ++mute * workerData.askMs >= workerData.muteMs) return end(['answers nobody, though its main thread runs']);
      setTimeout(ask, ok ? workerData.askMs : 0);
    };
    // (a miss takes the whole time limit, so misses are counted in time)
    const late = setTimeout(() => done(false), workerData.askMs);
    const req = http.get(workerData.url, { agent: false }, (r) => { r.resume(); clearTimeout(late); done(true); });
    req.on('error', () => undefined);
  };
  ask();
}
const t = setInterval(() => {
  const n = Atomics.load(beat, 0);
  if (n !== last) {
    last = n; silent = 0;
    const f = Atomics.load(beat, 1);
    if (f !== files) { files = f; held = 0; }
    else if (++held * workerData.tickMs >= workerData.muteMs) { clearInterval(t); end(['reads no files: all its file threads wait for storage that hangs']); }
    return;
  }
  if (++silent * workerData.tickMs < workerData.waitMs) return;
  clearInterval(t);
  where();
}, workerData.tickMs);
parentPort.postMessage('ready');
`;

/** Starts the watch; returns a stop function (a shutdown that takes its time is not a hang). */
export function watchHangs(o: { file?: string; waitMs?: number; /** the app's own address, asked until it answers nobody for `muteMs` */ url?: string; muteMs?: number; onError?: (e: Error) => void } = {}): () => void {
  const waitMs = o.waitMs ?? HANG_WAIT_S * 1000;
  if (!(waitMs > 0)) return () => undefined;
  const muteMs = o.muteMs ?? MUTE_WAIT_S * 1000;
  const shared = new SharedArrayBuffer(8);
  const beat = new Int32Array(shared);
  const tickMs = Math.max(50, Math.min(5000, waitMs / 6));
  let reading = false;
  const timer = setInterval(() => {
    Atomics.add(beat, 0, 1);
    if (reading) return;
    reading = true;
    stat('/', () => {
      reading = false;
      Atomics.add(beat, 1, 1);
    });
  }, tickMs / 2);
  timer.unref();
  const w = new Worker(WORKER, { eval: true, workerData: { beat: shared, waitMs, tickMs, file: o.file, url: o.url, muteMs, askMs: muteMs / 10 } });
  w.unref();
  w.on('error', (e) => o.onError?.(e as Error));
  return () => {
    clearInterval(timer);
    void w.terminate();
  };
}

/** what the last run was stuck on, once: the file is kept as hang-last.json for a later look */
export function lastHang(file: string): HangReport | undefined {
  try {
    if (!existsSync(file)) return undefined;
    const r = JSON.parse(readFileSync(file, 'utf8')) as HangReport;
    renameSync(file, file.replace(/\.json$/, '-last.json'));
    return r;
  } catch {
    return undefined;
  }
}
