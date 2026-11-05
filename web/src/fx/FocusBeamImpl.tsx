// libraries.dev border-beam: one subtle travelling beam on the focused tile. A single instance for the whole app (FocusBeam in Libs.tsx moves it).
import { BorderBeam } from 'border-beam';

export default function FocusBeamImpl({ w, h, r }: { w: number; h: number; r: number }) {
  return (
    <BorderBeam size="sm" colorVariant="mono" theme="dark" strength={0.5} brightness={1.05} borderRadius={r} duration={3.2}>
      <div style={{ width: w, height: h, borderRadius: r, pointerEvents: 'none' }} />
    </BorderBeam>
  );
}
