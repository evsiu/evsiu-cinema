// The Zidoo's app talks to its page through a content script (assets/evsiu-bridge/bridge.js). The server's Content-Security-Policy refuses
// eval in the page, and the script used the page's eval: Back, "the player closed" and the page check never arrived, and the app reloaded a
// working page after every film and 20 s after every load (Edison, 22 Dec 2026). The real script runs here against a page like that.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { securityHeaders } from '../../server/src/security/hardening';

type Msg = { t: string; id?: number; v?: unknown };

function bridge() {
  const got: string[] = [];
  const sent: Msg[] = [];
  let listen: (m: unknown) => void = () => {};
  const pageWindow = {
    Object,
    eval: () => {
      throw new EvalError('call to eval() blocked by CSP');
    },
    __evsiuNativeEvent: (j: string) => void got.push(j),
  };
  const port = { postMessage: (m: Msg) => void sent.push(m), onMessage: { addListener: (f: typeof listen) => void (listen = f) }, onDisconnect: { addListener: () => {} }, disconnect: () => {} };
  const window = { wrappedJSObject: pageWindow, addEventListener: () => {}, dispatchEvent: () => true, CustomEvent: class {} };
  const document = { addEventListener: () => {}, getElementById: (id: string) => (id === 'root' ? { childElementCount: 1 } : null) };
  const scope = createContext({
    window,
    document,
    setTimeout,
    browser: { runtime: { connectNative: () => port } },
    exportFunction: (f: unknown, o: Record<string, unknown>, x: { defineAs: string }) => void (o[x.defineAs] = f),
  });
  runInContext(readFileSync(resolve(__dirname, '../../clients/android-tv/app/src/gecko/assets/evsiu-bridge/bridge.js'), 'utf8'), scope);
  const ask = (js: string) => {
    const id = sent.length + 1;
    listen({ t: 'eval', id, js });
    return sent.find((m) => m.t === 'evalr' && m.id === id)?.v;
  };
  return { got, ask };
}

describe('the Zidoo app reaches its page although the page may not eval', () => {
  it('the server does refuse eval', () => {
    const csp = securityHeaders({ https: false, html: true, api: false })['Content-Security-Policy']!;
    expect(/script-src ([^;]*)/.exec(csp)![1]).not.toContain("'unsafe-eval'");
  });
  it('the page check gets its answer', () => {
    expect(bridge().ask("(function(){var r=document.getElementById('root');return r&&r.childElementCount?1:0})()")).toBe('1');
    expect(bridge().ask('1')).toBe('1');
  });
  it("the player's events reach the page's own functions", () => {
    const b = bridge();
    b.ask('window.__evsiuNativeEvent&&window.__evsiuNativeEvent("{\\"type\\":\\"closed\\"}")');
    expect(b.got).toEqual(['{"type":"closed"}']);
  });
  it('a script that fails answers null, never nothing', () => {
    expect(bridge().ask('nope()')).toBe('null');
  });
});
