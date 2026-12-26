// Imported first by index.ts: settings that must be in place before Node's libuv thread pool starts (sharp's resizes,
// fs, name look-ups and crypto all run on it; the default 4 threads let a cold page's image encodes queue behind file reads).
// Up to 10 of these may be reading the media mount (server/src/playback/mountio.ts); the rest stay free if it stops answering.
process.env.UV_THREADPOOL_SIZE ??= '16';
