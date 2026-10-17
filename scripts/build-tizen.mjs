// Builds the packaged Samsung TV app into dist/tizen/: a classic (non-module) bundle for Chromium 85 (Tizen 6.5),
// hash router, LiveSource. The server address is asked for on first run (home-network address; the Cloudflare
// tunnel can't stream video). VITE_API_BASE only pre-fills that field.
//   npm run build:tizen   → dist/tizen/ (open it with the Tizen VS Code extension to package + sign)
import { execSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
execSync('npx vite build --config web/vite.tizen.config.ts', { stdio: 'inherit', env: { ...process.env } });
copyFileSync('tizen/config.xml', 'dist/tizen/config.xml');
copyFileSync('web/public/icons/icon-512.png', 'dist/tizen/icon.png');
console.log('dist/tizen ready (classic bundle, Chromium 85 target). Package + sign it with the Tizen VS Code extension (see README).');
