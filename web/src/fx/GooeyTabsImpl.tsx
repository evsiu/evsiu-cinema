// libraries.dev liquid-gooey: the top-bar tab indicator is a liquid blob that stretches after the active tab (Move). Lazy, capable devices only.
import { Liquid } from 'liquid-gooey';

export default function GooeyTabsImpl({ x, w, h }: { x: number; w: number; h: number }) {
  return (
    <Liquid className="tab-goo" blur={5} contrast={14} fill="rgba(255,255,255,0.2)" shadow="0 1px 2px rgba(0,0,0,.2)" aria-hidden="true">
      <Liquid.Item effect="move" move={{ springiness: 0.55, trail: 0.4 }}>
        <div className="tab-goo-blob" style={{ width: w, height: h, transform: `translate3d(${x}px,0,0)` }} />
      </Liquid.Item>
    </Liquid>
  );
}
