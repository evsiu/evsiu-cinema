// The swarm's renderers. ONE canvas, ONE renderer for its whole life:
//   gl   WebGL1 fragment shader: the metaball field is evaluated for every device pixel (never a low-res field scaled up) and the edge is
//        anti-aliased from the field's own gradient, so the rim is exactly one device pixel wide at any DPR (the "signed distance" trick:
//        (s - 1) / |grad s| is the distance to the iso-line in uv units).
//   vec  no WebGL: the same field sampled on a coarse grid ONLY to find the contour (marching squares, linear interpolation), then the
//        contour is a vector path filled by the 2D canvas at full device resolution, so the edge is as crisp as the shader's. Colour comes
//        from radial gradients clipped to that path.
// `rasterField` is the same maths on the CPU (unit tests, bound checks, lab metrics); it is never used on screen.
import type { Ball } from './swarmScenes';
import { MAX_BALLS } from './swarmScenes';
import type { RGB } from './swarm';
import { coverage, MAX_FLOATS } from './swarmTiles';

/** uniforms of the opt-in fx shader (fx/swarmFx.ts); the default shader ignores them */
export interface FxUniforms {
  live: number;
  ph: number;
  /** outline ring amount (reduced motion: an error cue that needs no motion) */
  ring: number;
  /** gradient anchor bias -1..1 (palette coordinate shift) */
  bias?: number;
  /** layer weights of the livelier gradient: flow, iridescent rim, inner glow, specular (default all 1; the lab turns them off one by one) */
  layers?: [number, number, number, number];
}

export interface SwarmRenderer {
  readonly kind: 'gl' | 'vec';
  /** set the drawing buffer to `cssPx * dpr` whole device pixels; returns that size. Safe to call every frame (a no-op when unchanged). */
  resize(cssPx: number, dpr: number): number;
  /** draw one frame (synchronous: call it right after resize in the same task and nothing blank is ever shown) */
  draw(balls: Ball[], pal: RGB[], alpha: number, fx?: FxUniforms): void;
  destroy(): void;
}

const hat = (c: number, k: number) => Math.max(0, 1 - Math.abs(c - k));
/** palette position c (0..3, fractional) -> colour, by hat weights (the same formula as the shader) */
export function colorAt(c: number, pal: RGB[]): RGB {
  const r: RGB = [0, 0, 0];
  for (let k = 0; k < 4; k++) {
    const w = hat(c, k);
    const p = pal[k % pal.length]!;
    r[0] += p[0] * w;
    r[1] += p[1] * w;
    r[2] += p[2] * w;
  }
  return r;
}

// ---- CPU reference --------------------------------------------------------------------------------------------------------------------------

/** field strength at a point (unit coords) */
export function fieldAt(balls: Ball[], x: number, y: number): number {
  let s = 0;
  for (const b of balls) {
    if (b.r <= 0.0005) continue;
    let dx = x - b.x, dy = y - b.y;
    if (b.x2 != null && b.y2 != null) {
      const sx = b.x2 - b.x, sy = b.y2 - b.y;
      const L = sx * sx + sy * sy;
      if (L > 1e-8) {
        const u = Math.max(0, Math.min(1, (dx * sx + dy * sy) / L));
        dx -= u * sx;
        dy -= u * sy;
      }
    }
    s += (b.r * b.r) / (dx * dx + dy * dy + 1e-4);
  }
  return s;
}

/** RGBA (straight alpha) of the swarm on an F x F grid, the same maths as the shader */
export function rasterField(balls: Ball[], pal: RGB[], F: number, alpha = 1): Uint8ClampedArray {
  const d = new Uint8ClampedArray(F * F * 4);
  const live = balls.filter((b) => b.r > 0.0005);
  for (let py = 0; py < F; py++) {
    for (let px = 0; px < F; px++) {
      const x = (px + 0.5) / F - 0.5, y = (py + 0.5) / F - 0.5;
      let s = 0, gx = 0, gy = 0, cr = 0, cg = 0, cb = 0;
      for (const b of live) {
        let dx = x - b.x, dy = y - b.y;
        if (b.x2 != null && b.y2 != null) {
          const sx = b.x2 - b.x, sy = b.y2 - b.y;
          const L = sx * sx + sy * sy;
          if (L > 1e-8) {
            const u = Math.max(0, Math.min(1, (dx * sx + dy * sy) / L));
            dx -= u * sx;
            dy -= u * sy;
          }
        }
        const d2 = dx * dx + dy * dy + 1e-4;
        const v = (b.r * b.r) / d2;
        s += v;
        gx += (-2 * v * dx) / d2;
        gy += (-2 * v * dy) / d2;
        const c = colorAt(b.c, pal);
        cr += c[0] * v;
        cg += c[1] * v;
        cb += c[2] * v;
      }
      const k = (py * F + px) * 4;
      if (s < 1e-3) continue;
      const g = Math.hypot(gx, gy) + 1e-4;
      const aa = Math.max(0, Math.min(1, (((s - 1) / g) * F) * 0.9 + 0.5));
      d[k] = cr / s;
      d[k + 1] = cg / s;
      d[k + 2] = cb / s;
      d[k + 3] = aa * alpha * 255;
    }
  }
  return d;
}

// ---- WebGL ----------------------------------------------------------------------------------------------------------------------------------

const VS = 'attribute vec2 aPos;varying vec2 vUv;void main(){vUv=vec2(aPos.x*0.5,-aPos.y*0.5);gl_Position=vec4(aPos,0.0,1.0);}';
const FS = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
#define N ${MAX_BALLS}
uniform vec4 uA[N];
uniform vec4 uB[N];
uniform vec3 uC[N];
uniform float uN;
uniform float uAlpha;
uniform float uPx;
varying vec2 vUv;
void main(){
  float s=0.0;vec3 col=vec3(0.0);vec2 g=vec2(0.0);
  for(int i=0;i<N;i++){
    if(float(i)>=uN)break;
    vec4 a=uA[i];
    vec2 p=vUv-a.xy;
    vec4 b=uB[i];
    p-=clamp(dot(p,b.zw),0.0,1.0)*b.xy;
    float d2=dot(p,p)+0.0001;
    float v=a.z*a.z/d2;
    s+=v;
    g+=(-2.0*v/d2)*p;
    col+=uC[i]*v;
  }
  if(s<0.001){gl_FragColor=vec4(0.0);return;}
  float gl=length(g)+0.0001;
  float aa=clamp(((s-1.0)/gl)/uPx*0.9+0.5,0.0,1.0)*uAlpha;
  gl_FragColor=vec4(col/s*aa,aa);
}`;

class GLRenderer implements SwarmRenderer {
  readonly kind = 'gl' as const;
  private gl: WebGLRenderingContext;
  private prog: WebGLProgram | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  private buf: WebGLBuffer | null = null;
  private A = new Float32Array(MAX_BALLS * 4);
  private Bv = new Float32Array(MAX_BALLS * 4);
  private Cv = new Float32Array(MAX_BALLS * 3);
  private V = new Float32Array(MAX_FLOATS);
  private size = 0;
  private lost = false;
  private onLost = (e: Event) => {
    e.preventDefault();
    this.lost = true;
  };
  private onRestored = () => {
    this.lost = false;
    this.build();
  };
  constructor(private canvas: HTMLCanvasElement, gl: WebGLRenderingContext, private fs: string = FS) {
    this.gl = gl;
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
    this.build();
  }
  /** throws when the shader does not compile (the caller then falls back to the vector renderer on a fresh canvas) */
  private build() {
    const gl = this.gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`swarm shader: ${gl.getShaderInfoLog(s) ?? 'compile failed'}`);
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, this.fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('swarm shader: link failed');
    this.prog = p;
    gl.useProgram(p);
    for (const n of ['uA', 'uB', 'uC', 'uN', 'uD', 'uP0', 'uP1', 'uP2', 'uP3', 'uAlpha', 'uPx', 'uL', 'uS', 'uM']) this.loc[n] = gl.getUniformLocation(p, n);
    this.buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, this.V.byteLength, gl.DYNAMIC_DRAW);
    const a = gl.getAttribLocation(p, 'aPos');
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
  }
  resize(cssPx: number, dpr: number): number {
    const px = Math.max(8, Math.round(cssPx * dpr));
    if (px !== this.size || this.canvas.width !== px) {
      this.size = px;
      this.canvas.width = px;
      this.canvas.height = px;
      this.gl.viewport(0, 0, px, px);
    }
    return px;
  }
  draw(balls: Ball[], pal: RGB[], alpha: number, fx?: FxUniforms) {
    if (this.lost || !this.prog) return;
    const gl = this.gl;
    this.A.fill(0);
    this.Bv.fill(0);
    this.Cv.fill(0);
    // only the balls that are there: an empty place in the list would still cost a round of the loop for every pixel
    let n = 0;
    for (const b of balls) {
      if (b.r <= 0.0005 || n >= MAX_BALLS) continue;
      const i = n++;
      this.A[i * 4] = b.x;
      this.A[i * 4 + 1] = b.y;
      this.A[i * 4 + 2] = Math.max(0, b.r);
      this.A[i * 4 + 3] = b.c;
      // a capsule's axis, and the same divided by its length squared (the shader's nearest point on it); zeros for a round ball
      const sx = (b.x2 ?? b.x) - b.x, sy = (b.y2 ?? b.y) - b.y, L = sx * sx + sy * sy;
      if (L > 1e-8) {
        this.Bv[i * 4] = sx;
        this.Bv[i * 4 + 1] = sy;
        this.Bv[i * 4 + 2] = sx / L;
        this.Bv[i * 4 + 3] = sy / L;
      }
      // the ball's colour (a blend of up to two neighbouring palette entries by its index b.c) is worked out here once per ball, not once per pixel
      let r = 0, g = 0, bl = 0;
      for (let k = 0; k < 4; k++) {
        const w = Math.max(0, 1 - Math.abs(b.c - k));
        if (w <= 0) continue;
        const c = pal[k % pal.length]!;
        r += c[0] * w;
        g += c[1] * w;
        bl += c[2] * w;
      }
      this.Cv[i * 3] = r / 255;
      this.Cv[i * 3 + 1] = g / 255;
      this.Cv[i * 3 + 2] = bl / 255;
    }
    gl.uniform4fv(this.loc.uA!, this.A);
    gl.uniform4fv(this.loc.uB!, this.Bv);
    gl.uniform3fv(this.loc.uC!, this.Cv);
    gl.uniform1f(this.loc.uN!, n);
    if (this.loc.uP0) {
      // the opt-in fx shader (swarmFx.ts) also takes colours from the palette itself: its flow and its rim
      for (let k = 0; k < 4; k++) {
        const c = pal[k % pal.length]!;
        gl.uniform3f(this.loc[`uP${k}`]!, c[0] / 255, c[1] / 255, c[2] / 255);
      }
    }
    gl.uniform1f(this.loc.uAlpha!, alpha);
    gl.uniform1f(this.loc.uPx!, 1 / this.size);
    if (fx) {
      gl.uniform2f(this.loc.uL!, fx.live, fx.ph);
      gl.uniform2f(this.loc.uD!, Math.cos(fx.ph * 0.21), Math.sin(fx.ph * 0.21));
      gl.uniform2f(this.loc.uS!, fx.ring, fx.bias ?? 0);
      const m = fx.layers ?? [1, 1, 1, 1];
      gl.uniform4f(this.loc.uM!, m[0], m[1], m[2], m[3]);
    }
    gl.clear(gl.COLOR_BUFFER_BIT);
    const count = coverage(balls, this.size, !!fx && fx.ring > 0.001, this.V);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.V.subarray(0, count * 2));
    gl.drawArrays(gl.TRIANGLES, 0, count);
  }
  destroy() {
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    // free the context once the canvas is really gone (not when React merely re-runs the effect on the same canvas)
    const { canvas, gl } = this;
    setTimeout(() => {
      if (!canvas.isConnected) (gl.getExtension('WEBGL_lose_context') as { loseContext?: () => void } | null)?.loseContext?.();
    }, 100);
  }
}

// ---- vector (no WebGL) -----------------------------------------------------------------------------------------------------------------------

class VecRenderer implements SwarmRenderer {
  readonly kind = 'vec' as const;
  private size = 0;
  constructor(private canvas: HTMLCanvasElement, private ctx: CanvasRenderingContext2D, private grid = 64) {}
  resize(cssPx: number, dpr: number): number {
    const px = Math.max(8, Math.round(cssPx * dpr));
    if (px !== this.size || this.canvas.width !== px) {
      this.size = px;
      this.canvas.width = px;
      this.canvas.height = px;
    }
    return px;
  }
  draw(balls: Ball[], pal: RGB[], alpha: number, fx?: FxUniforms) {
    const ctx = this.ctx;
    const W = this.size;
    const G = this.grid;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, W);
    const live = balls.filter((b) => b.r > 0.0005);
    if (!live.length) return;
    // contour function f = 1 - 1/s (zero on the iso-line, ~linear across it, bounded above)
    const f = new Float32Array((G + 1) * (G + 1));
    for (let j = 0; j <= G; j++) for (let i = 0; i <= G; i++) f[j * (G + 1) + i] = Math.max(-2, 1 - 1 / Math.max(0.02, fieldAt(live, i / G - 0.5, j / G - 0.5)));
    ctx.setTransform(W, 0, 0, W, W / 2, W / 2);
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    const px = [0, 1, 1, 0];
    const py = [0, 0, 1, 1];
    const gx = (i: number) => i / G - 0.5;
    for (let j = 0; j < G; j++) {
      for (let i = 0; i < G; i++) {
        const v = [f[j * (G + 1) + i]!, f[j * (G + 1) + i + 1]!, f[(j + 1) * (G + 1) + i + 1]!, f[(j + 1) * (G + 1) + i]!];
        if (v[0]! < 0 && v[1]! < 0 && v[2]! < 0 && v[3]! < 0) continue;
        let first = true;
        for (let k = 0; k < 4; k++) {
          const k2 = (k + 1) % 4;
          if (v[k]! >= 0) {
            const x = gx(i + px[k]!), y = gx(j + py[k]!);
            if (first) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
            first = false;
          }
          if (v[k]! >= 0 !== v[k2]! >= 0) {
            const t = v[k]! / (v[k]! - v[k2]!);
            const x = gx(i + px[k]! + (px[k2]! - px[k]!) * t), y = gx(j + py[k]! + (py[k2]! - py[k]!) * t);
            if (first) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
            first = false;
          }
        }
        ctx.closePath();
      }
    }
    ctx.save();
    ctx.clip('nonzero');
    // colour: a base of the mean colour, then each ball's own colour as a soft radial, clipped to the exact contour
    let wsum = 0;
    const base: RGB = [0, 0, 0];
    for (const b of live) {
      const c = colorAt(b.c, pal);
      const w = b.r * b.r;
      base[0] += c[0] * w;
      base[1] += c[1] * w;
      base[2] += c[2] * w;
      wsum += w;
    }
    ctx.fillStyle = `rgb(${Math.round(base[0] / wsum)},${Math.round(base[1] / wsum)},${Math.round(base[2] / wsum)})`;
    ctx.fillRect(-0.5, -0.5, 1, 1);
    for (const b of live) {
      const c = colorAt(b.c, pal);
      const rgb = `${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])}`;
      if (b.x2 != null && b.y2 != null && (b.x2 - b.x) ** 2 + (b.y2 - b.y) ** 2 > 1e-8) {
        ctx.strokeStyle = `rgba(${rgb},0.8)`;
        ctx.lineCap = 'round';
        ctx.lineWidth = b.r * 2;
        ctx.beginPath();
        ctx.moveTo(b.x, b.y);
        ctx.lineTo(b.x2, b.y2);
        ctx.stroke();
      } else {
        const g = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r * 2.1);
        g.addColorStop(0, `rgba(${rgb},1)`);
        g.addColorStop(0.55, `rgba(${rgb},0.85)`);
        g.addColorStop(1, `rgba(${rgb},0)`);
        ctx.fillStyle = g;
        ctx.fillRect(b.x - b.r * 2.1, b.y - b.r * 2.1, b.r * 4.2, b.r * 4.2);
      }
    }
    ctx.restore();
    // fx without WebGL: an error still reads: the body's outline is drawn as a ring (the same cue as reduced motion)
    const rg = fx ? Math.min(1, fx.ring) : 0;
    if (rg > 0.02) {
      ctx.globalAlpha = alpha * rg * 0.85;
      ctx.lineWidth = Math.max(1.5, 2.2) / W;
      ctx.lineJoin = 'round';
      const lt = (v: number) => Math.round(v + (255 - v) * 0.55);
      ctx.strokeStyle = `rgb(${lt(base[0] / wsum)},${lt(base[1] / wsum)},${lt(base[2] / wsum)})`;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
  destroy() {
    /* nothing to release */
  }
}

/** one renderer for one canvas, chosen once. `gl` needs WebGL1 and a shader that compiles; anything else gets the vector renderer on the same canvas. */
export function createRenderer(canvas: HTMLCanvasElement, opts: { gl: boolean; grid?: number; /** fragment shader source for the opt-in fx (fx/swarmFx.ts FS_FX); default shader when omitted */ fs?: string }): SwarmRenderer | null {
  if (opts.gl) {
    try {
      const gl = (canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'low-power' }) ??
        canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
      if (gl) return new GLRenderer(canvas, gl, opts.fs ?? FS);
    } catch {
      /* fall through to the vector renderer; a canvas that already holds a GL context cannot give a 2D one, so the caller retries on a fresh canvas */
      return null;
    }
  }
  const ctx = canvas.getContext('2d');
  return ctx ? new VecRenderer(canvas, ctx, opts.grid ?? 64) : null;
}
