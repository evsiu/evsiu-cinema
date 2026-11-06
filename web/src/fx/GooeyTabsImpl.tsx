// libraries.dev liquid-gooey: the active-tab indicator is a liquid blob that stretches after the active tab (Move). Lazy, capable devices only.
// Two uses: the top bar (`.tabbar .tab.active`) and the segmented controls of Live and Sports (`.sg-seg .seg.on`, `seg`).
import { Liquid } from 'liquid-gooey';

export default function GooeyTabsImpl({ x, y, w, h, seg }: { x: number; y?: number; w: number; h: number; seg?: boolean }) {
  return (
    <Liquid
      className={seg ? 'seg-goo' : 'tab-goo'}
      blur={seg ? 4 : 5}
      contrast={14}
      fill={seg ? 'rgba(255,255,255,0.92)' : 'rgba(255,255,255,0.2)'}
      shadow={seg ? '0 4px 10px rgba(0,0,0,.35)' : '0 1px 2px rgba(0,0,0,.2)'}
      aria-hidden="true"
    >
      <Liquid.Item effect="move" move={{ springiness: 0.55, trail: 0.4 }}>
        <div className={seg ? 'seg-goo-blob' : 'tab-goo-blob'} style={{ width: w, height: h, top: y, transform: `translate3d(${x}px,0,0)` }} />
      </Liquid.Item>
    </Liquid>
  );
}
