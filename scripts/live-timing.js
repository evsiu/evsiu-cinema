// Read-only server timing against the live evsiu Cinema, run from the browser console on the app's own origin after
// signing in (it reuses the app's session; it only sends GETs — no plays, no requests, nothing written).
// Paste into DevTools → Console on http://192.168.12.90:8473 (or cinema.evsiu.com). Prints a table and returns it.
// What to look for:
//  · /api/home (2nd+): total < ~60 ms on the LAN, `snap` = fresh, ttfb close to total; `partial` empty.
//  · /api/home 1st right after a server restart may be `built`/`partial`: asking again within ~2 s should be complete.
//  · `enc` br and a small `kB` (compressed) for the JSON pages; `304` rows show revalidation cost.
//  · images: `hit` rows (2nd fetch) should be a few ms; the 1st fetch of a new width = TMDB + resize + AVIF (≤ ~400 ms).
//  · /healthz → images.sharp true with avif/webp/jpeg; speed.seerr.state "closed"; speed.lastWarm without error.
(async () => {
  const sid = JSON.parse(localStorage.getItem('evsiu.cinema.live.session') || 'null');
  if (!sid) return console.warn('Sign in to a profile in this tab first.');
  const H = { 'x-evsiu-session': sid };
  const rows = [];
  const t = async (label, url, extra = {}) => {
    const t0 = performance.now();
    const r = await fetch(url, { headers: { ...H, ...extra }, cache: 'no-store' });
    const t1 = performance.now();
    const body = await r.arrayBuffer();
    const t2 = performance.now();
    const e = performance.getEntriesByName(new URL(url, location.href).href).pop();
    rows.push({ label, status: r.status, total: +(t2 - t0).toFixed(1), ttfb: +(t1 - t0).toFixed(1), server: e?.serverTiming?.map((x) => x.duration).join(',') || '', snap: r.headers.get('x-evsiu-snapshot') || '', partial: r.headers.get('x-evsiu-partial') || '', enc: r.headers.get('content-encoding') || '', kB: +((e?.transferSize || body.byteLength) / 1024).toFixed(1) });
    return { r, body };
  };
  const json = (b) => JSON.parse(new TextDecoder().decode(b.body));
  await t('profiles', '/api/profiles');
  const h1 = await t('home #1', '/api/home');
  await t('home #2', '/api/home');
  const h3 = await t('home #3', '/api/home');
  const etag = h3.r.headers.get('etag');
  if (etag) await t('home 304', '/api/home', { 'if-none-match': etag });
  await t('movies #1', '/api/home/movie');
  await t('movies #2', '/api/home/movie');
  await t('shows', '/api/home/show');
  await t('netflix #1', '/api/service/netflix');
  await t('netflix #2', '/api/service/netflix');
  await t('browse p1', '/api/browse?kind=all&sort=popular&page=1');
  await t('browse p2', '/api/browse?kind=all&sort=popular&page=2');
  const home = json(h1);
  const items = home.rows.flatMap((r) => r.items.map((i) => i.title));
  const tm = items.find((x) => x.id.startsWith('tmdb-movie-'));
  const nas = items.find((x) => x.availability?.state === 'ready');
  if (tm) {
    await t('title tmdb #1', `/api/title/movie/${tm.id}`);
    await t('title tmdb #2', `/api/title/movie/${tm.id}`);
    await t('trailer', `/api/trailer/movie/${tm.id}`);
  }
  if (nas) await t('title NAS', `/api/title/${nas.kind}/${nas.id}`);
  await t('search', '/api/search?q=the');
  await t('search (repeat)', '/api/search?q=the');
  const imgs = items.map((x) => x.poster?.url).filter((u) => u && u.includes('/api/img?')).slice(0, 3);
  for (const [i, u] of imgs.entries()) {
    const w = 480 + i * 160;
    await t(`poster w${w} #1`, `${u}&w=${w}`);
    await t(`poster w${w} hit`, `${u}&w=${w}`);
  }
  const hero = home.hero?.[0]?.backdrop?.url;
  if (hero) {
    await t('hero w3840 #1', `${hero}&w=3840`);
    await t('hero w3840 hit', `${hero}&w=3840`);
  }
  const hz = await (await fetch('/healthz', { cache: 'no-store' })).json();
  console.table(rows);
  console.log('healthz.images', hz.images, 'healthz.speed', hz.speed);
  return { rows, images: hz.images, speed: hz.speed };
})();
