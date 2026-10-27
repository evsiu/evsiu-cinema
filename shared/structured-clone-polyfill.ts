// evsiu:structuredClone-polyfill
// DiceBear's core calls structuredClone(), which Chromium before 98 lacks (the older Tizen / webOS TVs we support are on 85).
// Its inputs are plain JSON (options, seeds), so a JSON round trip is an exact copy. Imported before '@dicebear/core'.
const g = globalThis as { structuredClone?: <T>(v: T) => T };
if (typeof g.structuredClone !== 'function') g.structuredClone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
export {};
