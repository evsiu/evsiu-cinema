// Imported first by index.ts: settings that must be in place before Node's libuv thread pool starts (sharp's resizes,
// fs and crypto all run on it; the default 4 threads let a cold page's image encodes queue behind file reads).
process.env.UV_THREADPOOL_SIZE ??= '8';
