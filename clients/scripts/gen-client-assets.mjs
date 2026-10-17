// Generates the device-client assets from the web app's own sources (icon.svg, the Taliesin tokens, the bundled Jost /
// IBM Plex fonts) so every client looks like one product:
//   - Android TV / Fire TV: launcher icons (mipmap-*), the 320×180 leanback/Fire TV banner, res/font TTFs
//   - LG webOS: icon.png 80×80, largeIcon.png 130×130, splash 1920×1080
// Outputs are committed; re-run after changing web/public/icons/icon.svg:  node clients/scripts/gen-client-assets.mjs
import sharp from 'sharp';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const svg = readFileSync(join(root, 'web/public/icons/icon.svg'));
const BG = '#0E0F14';
const INK = '#F5F1EA';
const res = join(root, 'clients/android-tv/app/src/main/res');
const out = (p) => (mkdirSync(dirname(p), { recursive: true }), p);

// ---- fonts (WOFF → TTF; Android can't read WOFF/WOFF2) ----
const fs = (pkg, file) => join(root, 'node_modules/@fontsource', pkg, 'files', file);
const fonts = [
  [fs('jost', 'jost-latin-500-normal.woff'), out(join(res, 'font/jost_medium.ttf'))],
  [fs('jost', 'jost-latin-400-normal.woff'), out(join(res, 'font/jost_regular.ttf'))],
  [fs('ibm-plex-sans', 'ibm-plex-sans-latin-400-normal.woff'), out(join(res, 'font/ibm_plex_sans_regular.ttf'))],
  [fs('ibm-plex-sans', 'ibm-plex-sans-latin-600-normal.woff'), out(join(res, 'font/ibm_plex_sans_semibold.ttf'))],
];
execFileSync('python3', ['-I', join(root, 'clients/scripts/woff-to-ttf.py'), ...fonts.flat()], { stdio: 'inherit' });
// the tvOS app bundles the same TTFs (Info.plist UIAppFonts)
for (const [, ttf] of fonts) copyFileSync(ttf, out(join(root, 'clients/apple-tv/EvsiuCinemaTV/Resources/Fonts', ttf.split('/').pop())));
const jost = fonts[0][1];

const icon = (size) => sharp(svg, { density: Math.max(72, Math.ceil((72 * size) / 512) * 2) }).resize(size, size).png();

// ---- Android launcher icons (legacy square; the art already has its own dark field) ----
for (const [dpi, size] of [['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]]) {
  await icon(size).toFile(out(join(res, `mipmap-${dpi}/ic_launcher.png`)));
}

// ---- banner: 320×180 (xhdpi) — mark on the left, wordmark in Jost, the seal square, came-line rule ----
async function banner(w, h, file) {
  const mark = await icon(Math.round(h * 0.62)).toBuffer();
  const word = await sharp({ text: { text: `<span foreground="${INK}">evsiu Cinema</span>`, font: 'Jost Medium', fontfile: jost, rgba: true, dpi: Math.round((h / 180) * 150) } }).png().toBuffer();
  const wm = await sharp(word).metadata();
  const markX = Math.round(h * 0.16);
  const markY = Math.round((h - h * 0.62) / 2);
  const wordX = markX + Math.round(h * 0.62) + Math.round(h * 0.1);
  const maxWord = w - wordX - Math.round(h * 0.12);
  const wordBuf = wm.width > maxWord ? await sharp(word).resize({ width: maxWord }).toBuffer() : word;
  const wh = (await sharp(wordBuf).metadata()).height;
  const rule = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><line x1="${wordX}" y1="${Math.round(h / 2 + wh / 2 + h * 0.06)}" x2="${w - Math.round(h * 0.12)}" y2="${Math.round(h / 2 + wh / 2 + h * 0.06)}" stroke="#AFA99B" stroke-width="${Math.max(1, Math.round(h / 120))}"/></svg>`);
  await sharp({ create: { width: w, height: h, channels: 4, background: BG } })
    .composite([
      { input: mark, left: markX, top: markY },
      { input: wordBuf, left: wordX, top: Math.round(h / 2 - wh / 2) },
      { input: rule, left: 0, top: 0 },
    ])
    .png()
    .toFile(out(file));
}
await banner(320, 180, join(res, 'drawable-xhdpi/banner.png'));
await banner(1280, 720, join(root, 'clients/android-tv/store/banner-1280x720.png'));
await icon(512).toFile(out(join(root, 'clients/android-tv/store/icon-512.png')));

// ---- webOS ----
const webos = join(root, 'clients/webos/app');
await icon(80).toFile(out(join(webos, 'icon.png')));
await icon(130).toFile(out(join(webos, 'largeIcon.png')));
await banner(1920, 1080, join(webos, 'splash.png'));

console.log('client assets written');
