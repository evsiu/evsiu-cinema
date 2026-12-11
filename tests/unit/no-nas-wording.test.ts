import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

/**
 * Friends host their own copy on any machine (a PC, a mini PC, a NAS), so nothing a person reads in the apps may say
 * "NAS": "Leaves in 23h", not "Leaves the NAS in 23h". The scan reads only text (string literals, template text,
 * JSX text, Android strings.xml, Swift string literals); comments, code names (`nasLeaves`, `where=nas`) and server
 * log lines (console.*) are not user-facing and stay as they are. A string that is truly internal (a debug note,
 * a dev-only report) carries a `nas-ok` comment on its line with the reason.
 */
const ROOT = join(__dirname, '..', '..');
const WORD = /\bNAS\b/;
const TS_DIRS = ['web/src', 'shared', 'server/src'];
/** dev-only tools that never reach a screen */
const SKIP = [/^shared\/sim\//, /^shared\/prepare-weights-report\.ts$/];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === 'node_modules' || name === 'dist') continue;
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function isConsoleArg(node: ts.Node): boolean {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isCallExpression(p)) {
      const e = p.expression;
      if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'console') return true;
    }
    if (ts.isBlock(p) || ts.isSourceFile(p)) return false;
  }
  return false;
}

function scanTs(file: string, src: string): string[] {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, kind);
  const lines = src.split('\n');
  const hits: string[] = [];
  const visit = (n: ts.Node) => {
    let text: string | undefined;
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) text = n.text;
    else if (ts.isJsxText(n)) text = n.text;
    if (text && WORD.test(text) && !isConsoleArg(n) && !ts.isImportDeclaration(n.parent)) {
      const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line;
      if (!/nas-ok/.test(lines[line])) hits.push(`${relative(ROOT, file)}:${line + 1}: ${text.trim().slice(0, 120)}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return hits;
}

function scanLines(file: string, src: string, pick: (line: string) => string[]): string[] {
  return src.split('\n').flatMap((line, i) =>
    pick(line).filter((t) => WORD.test(t)).map((t) => `${relative(ROOT, file)}:${i + 1}: ${t.trim().slice(0, 120)}`));
}

describe('no "NAS" in user-facing text', () => {
  it('web, shared and server strings', () => {
    const hits = TS_DIRS.flatMap((d) => walk(join(ROOT, d)))
      .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts'))
      .filter((f) => !SKIP.some((re) => re.test(relative(ROOT, f).split('\\').join('/'))))
      .flatMap((f) => scanTs(f, readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });

  it('Fire TV / Android TV strings', () => {
    const dir = join(ROOT, 'clients/android-tv/app/src/main/res');
    const xml = walk(dir).filter((f) => f.endsWith('.xml'));
    const hits = xml.flatMap((f) => scanLines(f, readFileSync(f, 'utf8').replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ' ')),
      (l) => [...l.matchAll(/>([^<]+)</g), ...l.matchAll(/(?:android:)?(?:text|hint|contentDescription|title|label)="([^"]*)"/g)].map((m) => m[1])));
    const kt = walk(join(ROOT, 'clients/android-tv/app/src/main/java')).filter((f) => f.endsWith('.kt'));
    hits.push(...kt.flatMap((f) => scanLines(f, readFileSync(f, 'utf8'), (l) => (/^\s*(\/\/|\*|\/\*)/.test(l) || /Log\.[a-z]\(/.test(l) ? [] : [...l.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1])))));
    expect(hits).toEqual([]);
  });

  it('Apple TV and LG webOS text', () => {
    const swift = walk(join(ROOT, 'clients/apple-tv')).filter((f) => f.endsWith('.swift'));
    const hits = swift.flatMap((f) => scanLines(f, readFileSync(f, 'utf8'), (l) => (/^\s*\/\//.test(l) ? [] : [...l.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]))));
    const webos = walk(join(ROOT, 'clients/webos/app')).filter((f) => /\.(html|js)$/.test(f));
    hits.push(...webos.flatMap((f) => scanLines(f, readFileSync(f, 'utf8').replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ' ')),
      (l) => (/^\s*(\/\/|\*)/.test(l) ? [] : [...l.matchAll(/>([^<]+)</g), ...l.matchAll(/(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g)].map((m) => m[m.length - 1])))));
    const manifest = join(ROOT, 'web/public/manifest.webmanifest');
    hits.push(...scanLines(manifest, readFileSync(manifest, 'utf8'), (l) => [l]));
    expect(hits).toEqual([]);
  });

  it('catches the wording it bans', () => {
    expect(scanTs('x.tsx', 'const a = <p>Leaves the NAS soon</p>; const b = `On your NAS ${1}`;')).toHaveLength(2);
    expect(scanTs('x.ts', '// the NAS\nconsole.warn("NAS slow"); const nasLeaves = "where=nas";')).toHaveLength(0);
  });
});
