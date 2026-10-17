// Every endpoint template in @jellyfin/sdk's generated clients (method + path), read from the installed package, so
// tests can prove each Jellyfin request the BFF makes is a real SDK operation (names and paths, not hand-typed).
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

export interface SdkOp {
  file: string;
  name: string;
  method: string;
  template: string;
  re: RegExp;
}

const require = createRequire(import.meta.url);
const apiDir = join(dirname(require.resolve('@jellyfin/sdk/package.json')), 'lib/generated-client/api');

export const SDK_OPS: SdkOp[] = (() => {
  const out: SdkOp[] = [];
  for (const f of readdirSync(apiDir).filter((x) => x.endsWith('-api.js'))) {
    const src = readFileSync(join(apiDir, f), 'utf8');
    // "name: async (args, options = {}) => { const localVarPath = `/x/{y}`; ... method: 'GET'"
    const re = /(\w+): async \([^)]*\) => \{\s*(?:\/\/[^\n]*\n\s*)*(?:assertParamExists[^\n]*\n\s*|\/\/[^\n]*\n\s*)*const localVarPath = `([^`]+)`[\s\S]*?method: '(\w+)'/g;
    for (const m of src.matchAll(re)) {
      const template = m[2].replace(/\$\{encodeURIComponent\(String\((\w+)\)\)\}/g, '{$1}');
      if (out.some((o) => o.file === f && o.name === m[1])) continue;
      out.push({ file: f, name: m[1], method: m[3], template, re: new RegExp(`^${template.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\\?\{[^}]+\\?\}/g, '[^/]+').replace(/\{[^}]+\}/g, '[^/]+')}$`, 'i') });
    }
  }
  return out;
})();

/** the SDK operation(s) a concrete request matches */
export function sdkOpsFor(method: string, path: string): SdkOp[] {
  return SDK_OPS.filter((o) => o.method === method.toUpperCase() && o.re.test(path));
}
