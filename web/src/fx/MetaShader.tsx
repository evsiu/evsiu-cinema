// The real GPU metaballs (Paper Shaders, Apache-2.0). Own chunk: only loaded where the loader tier is "shader".
// Rendered at loader size with the resolution capped (the loader is small, so full device resolution would be wasted work):
// minPixelRatio 1 and a small max pixel count. The library pauses it while hidden or off screen.
import { Metaballs } from '@paper-design/shaders-react';
import type { LoaderFrame } from './loaderProgress';

export default function MetaShader({ frame, size }: { frame: LoaderFrame; size: number }) {
  const px = Math.round(size);
  return (
    <Metaballs
      style={{ width: px, height: px }}
      colorBack="#00000000"
      colors={frame.colors}
      count={Math.max(1, frame.count)}
      size={Math.min(1, frame.size)}
      speed={frame.speed}
      minPixelRatio={Math.min(2, Math.max(1, typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1))}
      maxPixelCount={px * px * 4}
    />
  );
}
