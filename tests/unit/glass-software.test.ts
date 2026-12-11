// Auto glass picks lite when the browser draws without a graphics card (friend's install, 11 Dec 2026: 12-20 fps in full glass)
import { afterEach, describe, expect, it, vi } from 'vitest';

function fakeDom(renderer: string | null) {
  const gl = renderer === null ? null : {
    RENDERER: 1,
    getExtension: (n: string) => (n === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: 2 } : n === 'WEBGL_lose_context' ? { loseContext: () => undefined } : null),
    getParameter: (k: number) => (k === 2 ? renderer : 'WebKit WebGL'),
  };
  vi.stubGlobal('document', { documentElement: { classList: { contains: () => false } }, createElement: () => ({ getContext: () => gl }) });
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/143.0', hardwareConcurrency: 16, deviceMemory: 8 });
}

async function lowEnd(renderer: string | null) {
  vi.resetModules();
  fakeDom(renderer);
  return (await import('../../web/src/app/glass')).lowEndDevice();
}

afterEach(() => vi.unstubAllGlobals());

describe('auto glass: software rendering', () => {
  it('Chrome on SwiftShader (GPU acceleration off) gets lite', async () => expect(await lowEnd('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)')).toBe(true));
  it('Mesa llvmpipe and the Windows basic driver get lite', async () => {
    expect(await lowEnd('llvmpipe (LLVM 17.0.6, 256 bits)')).toBe(true);
    expect(await lowEnd('ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe(true);
  });
  it('a real graphics card keeps full glass', async () => {
    expect(await lowEnd('ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe(false);
    expect(await lowEnd('Apple M2')).toBe(false);
  });
  it('no WebGL at all says nothing certain: full glass stays', async () => expect(await lowEnd(null)).toBe(false));
});
