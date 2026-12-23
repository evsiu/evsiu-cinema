// Measures one film against one server: start, a jump, a language switch. No progress reports, probe: true (no whole-title fill).
// One JSON line per round. MODE=pick lists films worth measuring; SPEAKERS=<film path> compares every speaker with the film's own sound.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { BASE = 'http://127.0.0.1:8080', MODE = 'play', ITEM, PROFILE, CAPS = 'chrome', AT = '1200', JUMP = '3000', ROUNDS = '1', LABEL = 'x', SPEAKERS = '', AUDIO = '' } = process.env;

if (MODE === 'pick') {
  const r = await (await fetch(`${process.env.JELLYFIN_URL}/Items?IncludeItemTypes=Movie&Recursive=true&Fields=MediaStreams,Path&Limit=1000`, { headers: { authorization: `MediaBrowser Token="${process.env.JELLYFIN_API_KEY}"` } })).json();
  for (const m of r.Items ?? []) {
    const au = (m.MediaStreams ?? []).filter((x) => x.Type === 'Audio' && !x.IsExternal);
    if (!au.length) continue;
    console.log(JSON.stringify({ id: `jf-${m.Id}`, name: m.Name, container: m.Container, min: Math.round((m.RunTimeTicks ?? 0) / 6e8), langs: new Set(au.map((x) => x.Language)).size, audio: au.slice(0, 6).map((x) => `${x.Index}:${x.Language ?? '?'}:${x.Codec}${/hd ma|atmos/i.test(x.Profile ?? '') ? '+' : ''}:${x.Channels}`).join(' '), path: m.Path }));
  }
  process.exit(0);
}
const v = { h264: true, hevc: true, hevcMain10: true, av1: true, vp9: true, maxWidth: 3840, h264Level: 52, hevcLevel: 153 };
const a = { aac: true, opus: true, flac: true, ac3: false, eac3: false, eac3Atmos: false, truehd: false, dts: false, maxChannels: 6 };
const caps = {
  chrome: { cls: 'chromium', video: v, hdr: { hdr10: true, hdr10plus: false, hlg: true, dv: false, dvRequiresFallback: false }, audio: a, passthrough: false, losslessBitstream: false, nativeHls: false, containers: ['mp4', 'webm'] },
  dolby: { cls: 'chromium', video: v, hdr: { hdr10: true, hdr10plus: false, hlg: true, dv: false, dvRequiresFallback: false }, audio: { ...a, ac3: true, eac3: true, eac3Atmos: true }, passthrough: true, losslessBitstream: false, nativeHls: false, tvEngine: true, containers: ['mp4', 'webm'] },
}[CAPS];
let H = { 'content-type': 'application/json' };
const t0 = () => performance.now(); const ms = (t) => Math.round(performance.now() - t);
const j = async (p, o = {}) => { const r = await fetch(BASE + p, { ...o, headers: { ...H, ...(o.headers ?? {}) }, signal: AbortSignal.timeout(60000) }); if (!r.ok) throw new Error(`${p.split('?')[0].slice(0, 40)} ${r.status} ${(await r.text()).slice(0, 160)}`); return r; };
const abs = (u, from) => new URL(u, new URL(from, BASE)).href.replace(new URL(BASE).origin, '');
const profs = await (await j('/api/profiles')).json(); const list = Array.isArray(profs) ? profs : profs.profiles;
const prof = PROFILE ? list.find((p) => p.name.toLowerCase().startsWith(PROFILE.toLowerCase())) : list[0];
const login = await (await j('/api/login', { method: 'POST', body: JSON.stringify({ profileId: prof.id, ...(process.env.PIN ? { pin: process.env.PIN } : {}) }) })).json();
H = { ...H, 'x-evsiu-session': login.session };
const parse = (txt, from) => { const o = []; let at = 0, d = 0; const m = /#EXT-X-MAP:URI="([^"]+)"/.exec(txt); for (const l of txt.split('\n').map((x) => x.trim())) { if (l.startsWith('#EXTINF:')) d = parseFloat(l.slice(8)); else if (l && !l.startsWith('#')) { o.push({ at, d, u: abs(l, from) }); at += d; } } return { init: m ? abs(m[1], from) : null, segs: o }; };
/** loudness (average, peak) in dB of every channel, in the file's own channel order */
const levels = (input, map = '0:a:0') => {
  try {
    const out = execFileSync('sh', ['-c', 'ffmpeg -hide_banner -nostdin "$@" -vn -sn -af astats=measure_overall=none:measure_perchannel=RMS_level+Peak_level -f null - 2>&1', 'x', ...input, '-map', map], { timeout: 90_000 }).toString();
    const g = (k) => [...out.matchAll(new RegExp(`${k} level dB: (\\S+)`, 'g'))].map((m) => Number(m[1]));
    return { layout: /Audio: [^\n]*?Hz, ([^,\n]+)/.exec(out)?.[1], rms: g('RMS'), peak: g('Peak') };
  } catch (e) { return { error: String(e.message ?? e).slice(0, 200) }; }
};
const seg = (pl, t) => pl.segs.find((s) => t >= s.at && t < s.at + s.d) ?? pl.segs.at(-1);
const get = async (u) => { const t = t0(); const r = await j(u); const h = ms(t); const b = Buffer.from(await r.arrayBuffer()); return { ms: ms(t), ttfb: h, kb: Math.round(b.length / 1024), b }; };
for (let i = 0; i < Number(ROUNDS); i++) {
  const r = { label: LABEL, caps: CAPS, round: i + 1 };
  try {
    const at = Number(AT) + i * 420, jump = Number(JUMP) + i * 420;
    let t = t0(); const T = t;
    const s = await (await j(`/api/play/${ITEM}`, { method: 'POST', body: JSON.stringify({ caps, clientClass: caps.cls, probe: true, startSec: at, ...(process.env.NO_DIRECT ? { noDirect: true } : {}), ...(AUDIO ? { audioIndex: Number(AUDIO) } : {}) }) })).json();
    r.play = ms(t); r.protocol = s.protocol; r.multi = /evsiu\/master/.test(s.url); r.tracks = (s.audioTracks ?? s.audio ?? []).map((x) => `${x.index}:${x.language ?? x.lang}`).join(' ');
    if (s.protocol !== 'hls') { t = t0(); const x = await j(s.url, { headers: { range: 'bytes=0-1048575' } }); await x.arrayBuffer(); r.first = ms(t); console.log(JSON.stringify(r)); continue; }
    const mu = s.url.replace(/^https?:\/\/[^/]+/, ''); const master = await (await j(mu)).text();
    r.codecs = /CODECS="([^"]+)"/.exec(master)?.[1];
    const vu = abs(master.split('\n').map((x) => x.trim()).find((l) => l && !l.startsWith('#')), mu);
    const media = [...master.matchAll(/#EXT-X-MEDIA:TYPE=AUDIO[^\n]*/g)].map((m) => ({ name: /NAME="([^"]*)"/.exec(m[0])?.[1], lang: /LANGUAGE="([^"]*)"/.exec(m[0])?.[1], ch: /CHANNELS="([^"]*)"/.exec(m[0])?.[1], on: /DEFAULT=YES/.test(m[0]), u: abs(/URI="([^"]*)"/.exec(m[0])[1], mu) }));
    r.renditions = media.map((m) => `${m.lang}/${m.ch}${m.on ? '*' : ''}`).join(' ');
    const vp = parse(await (await j(vu)).text(), vu); const cur = media.find((m) => m.on) ?? media[0];
    const ap = cur ? parse(await (await j(cur.u)).text(), cur.u) : null;
    const pair = async (pos, first) => { const [x, y, z, w] = await Promise.all([first && vp.init ? get(vp.init) : null, get(seg(vp, pos).u), ap && first && ap.init ? get(ap.init) : null, ap ? get(seg(ap, pos).u) : null]); return { v: y.ms, vkb: y.kb, a: w?.ms, akb: w?.kb, ai: z?.b, ab: w?.b }; };
    const st = await pair(at, true); r.startTotal = ms(T); r.startV = st.v; r.startA = st.a; r.startAkb = st.akb;
    if (SPEAKERS && ap) {
      const more = []; let p = seg(ap, at).at + seg(ap, at).d + 0.01;
      for (let k = 0; k < 7; k++) { const g = seg(ap, p); more.push((await get(g.u)).b); p = g.at + g.d + 0.01; }
      const f = join(mkdtempSync(join(tmpdir(), 'spk-')), 'x.mp4'); writeFileSync(f, Buffer.concat([st.ai ?? Buffer.alloc(0), st.ab, ...more]));
      const from = seg(ap, at).at, len = p - from;
      // the n-th sound track of the file: Jellyfin's own numbers also count the subtitle files beside it
      const film = AUDIO ? Math.max(0, (s.audioTracks ?? []).map((x) => x.index).sort((x, y) => x - y).indexOf(Number(AUDIO))) : 0;
      r.sent = levels(['-i', f]); r.film = levels(['-ss', String(from), '-t', String(len), '-i', SPEAKERS], `0:a:${film}`);
    }
    t = t0(); const jp = await pair(jump, false); r.jumpTotal = ms(t); r.jumpV = jp.v; r.jumpA = jp.a;
    const other = media.find((m) => m !== cur && m.lang !== cur?.lang) ?? media.find((m) => m !== cur);
    if (other) { t = t0(); const op = parse(await (await j(other.u)).text(), other.u); const [ini, sg] = await Promise.all([get(op.init), get(seg(op, jump + 6).u)]); r.switchTo = other.lang; r.switchTotal = ms(t); r.switchKb = sg.kb; }
  } catch (e) { r.error = String(e.message ?? e); }
  console.log(JSON.stringify(r));
}
