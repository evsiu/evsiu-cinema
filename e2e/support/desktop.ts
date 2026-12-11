import type { Page } from '@playwright/test';

/**
 * Make the page look like a desktop with a graphics card, so Auto effects / glass pick the full tier. CI and the cloud sandbox run
 * Chromium on few cores and with SwiftShader (software WebGL), which Auto rightly reads as a low-end device (web/src/app/glass.ts).
 */
export async function pretendDesktop(page: Page, cores = 8): Promise<void> {
  await page.addInitScript((n) => {
    Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => n });
    const UNMASKED_RENDERER = 0x9246;
    for (const C of [globalThis.WebGLRenderingContext, globalThis.WebGL2RenderingContext]) {
      if (!C) continue;
      const get = C.prototype.getParameter;
      C.prototype.getParameter = function (this: WebGLRenderingContext, k: number) {
        return k === UNMASKED_RENDERER ? 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0, D3D11)' : get.call(this, k);
      } as typeof get;
    }
  }, cores);
}
