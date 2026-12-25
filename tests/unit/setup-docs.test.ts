// The setup guides a newcomer follows: every link and heading they point at exists, and the lines to paste are the same everywhere.
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
const GUIDES = ['README.md', 'SELF-HOSTING.md', 'docs/README.md', 'docs/DEVELOPING.md', ...readdirSync(join(ROOT, 'docs/setup')).map((f) => `docs/setup/${f}`)];
/** the anchors GitHub gives a page's headings */
const anchors = (file: string) =>
  [...read(file).replace(/^```[\s\S]*?^```/gm, '').matchAll(/^#+ (.+)$/gm)].map((m) =>
    m[1]!.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/ /g, '-'));

describe('setup guides', () => {
  for (const file of GUIDES) {
    it(`${file}: every link leads somewhere`, () => {
      const broken = [...read(file).matchAll(/\]\((?!https?:)([^)\s#]*)(?:#([^)\s]+))?\)/g)].filter(([, path, hash]) => {
        const target = path ? join(ROOT, dirname(file), path) : join(ROOT, file);
        if (!existsSync(target)) return true;
        return hash !== undefined && (statSync(target).isDirectory() || !anchors(relative(ROOT, target)).includes(hash));
      });
      expect(broken.map((m) => m[0])).toEqual([]);
    });
  }

  it('the README and the guide give the same lines to paste, each on its own line', () => {
    const base = 'https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home';
    for (const file of ['README.md', 'SELF-HOSTING.md']) {
      expect(read(file).split('\n'), file).toContain(`curl -fsSL ${base}/install.sh | sudo bash`);
      expect(read(file).split('\n'), file).toContain(`irm ${base}/install.ps1 | iex`);
    }
  });

  it('the guide lists the questions the installer asks', () => {
    const asks = [...read('deploy/home/install.sh').matchAll(/^\s*ask \w+ "([^"]+)"|; ask \w+ "([^"]+)"/gm)].map((m) => (m[1] ?? m[2])!);
    expect(asks.length).toBeGreaterThan(8);
    const guide = read('SELF-HOSTING.md').toLowerCase();
    const missing = asks.map((q) => q.replace(/\$\(.*?\)\s*/g, '').replace(/ ?\(.*/, '').trim().toLowerCase()).filter((q) => !guide.includes(q));
    expect(missing).toEqual([]);
  });
});
