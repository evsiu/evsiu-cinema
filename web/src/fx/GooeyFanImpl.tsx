// libraries.dev liquid-gooey: the Subtile list fans out of its first item like droplets, then settles. Loaded lazily by fx/Libs.tsx
// (never on a TV / Lite / Off); idle cost is zero once the springs settle.
import { Children, useEffect, useState, type ReactNode } from 'react';
import { Liquid } from 'liquid-gooey';

export default function GooeyFanImpl({ children, pitch }: { children: ReactNode; pitch: number }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const r = requestAnimationFrame(() => requestAnimationFrame(() => setOpen(true)));
    return () => cancelAnimationFrame(r);
  }, []);
  return (
    <Liquid className="subtile-goo" blur={7} contrast={16} fill="rgba(255,255,255,0.16)" shadow="0 1px 2px rgba(0,0,0,.25)">
      {Children.toArray(children).map((c, i) => (
        <Liquid.Item key={i} y={open ? 0 : -i * pitch} transition="smooth" delay={i * 30} className="subtile-goo-item">
          {c}
        </Liquid.Item>
      ))}
    </Liquid>
  );
}
