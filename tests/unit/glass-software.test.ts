// Auto glass: lite only for TVs, browsers drawing without a graphics card, and weak phones/tablets. A real GPU on a desktop always keeps
// the clear Liquid Glass (Edison, 10 + 11 Dec 2026: "why do we keep having it switch back to matte").
import { afterEach, describe, expect, it, vi } from 'vitest';

const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const PHONE = 'Mozilla/5.0 (Linux; Android 14; Pixel 6a) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36';

function fakeDom(renderer: string | null, nav: { ua?: string; cores?: number; mem?: number; tv?: boolean } = {}) {
  const gl = renderer === null ? null : {
    RENDERER: 1,
    getExtension: (n: string) => (n === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: 2 } : n === 'WEBGL_lose_context' ? { loseContext: () => undefined } : null),
    getParameter: (k: number) => (k === 2 ? renderer : 'WebKit WebGL'),
  };
  vi.stubGlobal('document', { documentElement: { classList: { contains: (c: string) => c === 'layout-tv' && !!nav.tv } }, createElement: () => ({ getContext: () => gl }) });
  vi.stubGlobal('navigator', { userAgent: nav.ua ?? 'Mozilla/5.0 (X11; Linux x86_64) Chrome/143.0', hardwareConcurrency: nav.cores ?? 16, deviceMemory: nav.mem ?? 8 });
}

async function why(renderer: string | null, nav?: Parameters<typeof fakeDom>[1]) {
  vi.resetModules();
  fakeDom(renderer, nav);
  return (await import('../../web/src/app/glass')).liteReason();
}
async function lowEnd(renderer: string | null) {
  vi.resetModules();
  fakeDom(renderer);
  return (await import('../../web/src/app/glass')).lowEndDevice();
}

afterEach(() => vi.unstubAllGlobals());

describe('auto glass: software rendering', () => {
  it('Chrome on SwiftShader (GPU acceleration off) gets lite', async () => expect(await lowEnd('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)')).toBe(true));
  it('Mesa llvmpipe and the Windows basic driver (WARP) get lite', async () => {
    expect(await lowEnd('llvmpipe (LLVM 17.0.6, 256 bits)')).toBe(true);
    expect(await lowEnd('ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe(true);
  });
  it('no WebGL at all says nothing certain: full glass stays', async () => expect(await lowEnd(null)).toBe(false));
});

describe('auto glass: a real graphics card on a desktop always gets clear glass', () => {
  const GPUS = [
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 (0x00002684) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (AMD, AMD Radeon RX 7900 XTX Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)',
    'Apple M2',
  ];
  for (const g of GPUS) it(g, async () => expect(await why(g, { ua: WIN, cores: 24, mem: 8 })).toBeNull());
  it('even a 4-core laptop with little memory keeps it on a real GPU', async () => {
    expect(await why(GPUS[2]!, { ua: WIN, cores: 4, mem: 2 })).toBeNull();
    expect(await why(GPUS[5]!, { ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15', cores: 4 })).toBeNull();
  });
  it('the reason is named, so the log and Settings can say why', async () => {
    expect(await why('ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)', { ua: WIN, cores: 24 })).toBe('software');
    expect(await why(GPUS[0]!, { ua: WIN, tv: true })).toBe('tv');
    expect(await why('Mali-G52', { ua: PHONE, cores: 4 })).toBe('weak');
    expect(await why(null, { ua: WIN, cores: 4 })).toBe('weak'); // nothing known about the GPU: few cores still decide
  });
});

describe('auto glass is never decided from frame timing', () => {
  it('glass.ts measures no frames', async () => {
    const src = (await import('node:fs')).readFileSync(new URL('../../web/src/app/glass.ts', import.meta.url), 'utf8').replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, '');
    expect(src).not.toMatch(/requestAnimationFrame|performance\.now|PerformanceObserver|setTimeout/);
  });
});

describe('auto glass: every TV skips live filters; the Zidoo keeps the clear look, drawn once (glass-baked)', () => {
  const GECKO = 'Mozilla/5.0 (Android 11; Mobile; rv:162.0) Gecko/162.0 Firefox/162.0 evsiuCinemaTV/0.1.0-main.270 evsiuModel/Z9X_8K';
  const WEBVIEW = 'Mozilla/5.0 (Linux; Android 11; Z9X 8K Build/RD2A.211001.002; wv) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/83.0.4103.120 evsiuCinemaTV/0.1.0';
  const FIRE = 'Mozilla/5.0 (Linux; Android 9; AFTKA Build/PS7633) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36 evsiuCinemaTV/0.1.0';
  it('Gecko build (model token) and the system web view (model in the UA) are baked, a Fire TV is not', async () => {
    const { bakedGlass } = await import('../../web/src/app/glass');
    expect([GECKO, WEBVIEW, FIRE, PHONE].map((ua) => bakedGlass(ua))).toEqual([true, true, false, false]);
    expect(await why('Mali-G57', { ua: GECKO, tv: true, cores: 5 })).toBe('tv');
  });
  it('Fire TV and a plain TV layout stay lite', async () => {
    expect(await why('Mali-G52', { ua: FIRE, tv: true })).toBe('tv');
    expect(await why('Mali-G52', { ua: PHONE, tv: true })).toBe('tv');
  });
  it('baked: nothing invisible is drawn again on every frame of a 4K page (measured 22 Dec 2026: a scrolled frame cost 2.5 to 5 times as much)', async () => {
    const { readFileSync } = await import('node:fs');
    const read = (f: string) => readFileSync(new URL(`../../web/src/${f}`, import.meta.url), 'utf8');
    const css = read('styles/glass-baked.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/\.page-backdrop \{ display: none; \}/); // a black sheet on a black page
    expect(css).toMatch(/--atv-shadow-card: 0 0 transparent;/); // black shadows on black
    expect(css).toMatch(/:not\(\.npv\) \{ background: #000; \}/); // see-through while a native preview plays under the page
    expect(read('components/Hero.tsx')).toMatch(/if \(bakedGlass\(\) \|\| scrollDrivenParallax\(\)\) return/); // no parallax, neither the CSS nor the JS one
  });
});
