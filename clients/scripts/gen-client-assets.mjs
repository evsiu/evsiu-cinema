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

// ---- Android launcher icons: Fire TV's home row draws THIS square icon (not the banner) on the app tile and pads it
// with its own colour; custom/sideloaded apps cannot fill the tile, so the icon is TRANSPARENT (stamp + "media" only) and the
// tile colour shows through seamlessly ----
async function launcherIcon(size) {
  const m = Math.round(size * 0.5);
  const word = await sharp({ text: { text: `<span foreground="#FBF7F2">media</span>`, font: 'Jost Medium', fontfile: jost, rgba: true, dpi: Math.round((size / 180) * 150) } }).png().toBuffer();
  const wm = await sharp(word).metadata();
  const gap = Math.round(size * 0.06);
  const top = Math.round((size - (m + gap + wm.height)) / 2);
  const markR = await sharp(readFileSync(join(root, 'web/public/icons/seal-mark.svg')), { density: 300 }).resize(m, m).png().toBuffer();
  return sharp({ create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([
      { input: markR, left: Math.round((size - m) / 2), top },
      { input: word, left: Math.round((size - wm.width) / 2), top: top + m + gap },
    ])
    .png();
}
for (const [dpi, size] of [['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]]) {
  await (await launcherIcon(size)).toFile(out(join(res, `mipmap-${dpi}/ic_launcher.png`)));
}

// ---- banner: 320×180 (xhdpi) — the art FILLS the whole tile (Fire TV/Android TV show the banner edge to edge):
// solid black, the stamp and the "media" wordmark large and centred vertically ----
async function banner(w, h, file) {
  const m = Math.round(h * 0.56);
  const word = await sharp({ text: { text: `<span foreground="#FBF7F2">media</span>`, font: 'Jost Medium', fontfile: jost, rgba: true, dpi: Math.round((h / 180) * 230) } }).png().toBuffer();
  const wm = await sharp(word).metadata();
  const gap = Math.round(h * 0.09);
  const total = m + gap + wm.width;
  const markX = Math.round((w - total) / 2);
  const bg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#000000"/></svg>`);
  const markR = await sharp(readFileSync(join(root, 'web/public/icons/seal-mark.svg')), { density: 300 }).resize(m, m).png().toBuffer();
  await sharp(bg)
    .composite([
      { input: markR, left: markX, top: Math.round((h - m) / 2) },
      { input: word, left: markX + m + gap, top: Math.round((h - wm.height) / 2) },
    ])
    .png()
    .toFile(out(file));
}
await banner(320, 180, join(res, 'drawable-xhdpi/banner.png'));
await banner(1280, 720, join(root, 'clients/android-tv/store/banner-1280x720.png'));
await (await launcherIcon(512)).toFile(out(join(root, 'clients/android-tv/store/icon-512.png')));

// ---- webOS ----
const webos = join(root, 'clients/webos/app');
await icon(80).toFile(out(join(webos, 'icon.png')));
await icon(130).toFile(out(join(webos, 'largeIcon.png')));
await banner(1920, 1080, join(webos, 'splash.png'));

console.log('client assets written');
