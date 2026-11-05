// libraries.dev metal-fx: a thin liquid-metal ring on the primary Play / Resume pill. Lazy, capable devices only.
import { MetalFx } from 'metal-fx';
import type { ReactNode } from 'react';

export default function MetalPillImpl({ children }: { children: ReactNode }) {
  return (
    <MetalFx variant="button" preset="silver" theme="dark" strength={0.55}>
      {children as never}
    </MetalFx>
  );
}
