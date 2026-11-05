// libraries.dev border-beam: a slow pulse around a LIVE badge (the badge's own ping stays). Lazy, capable devices only.
import { BorderBeam } from 'border-beam';
import type { ReactNode } from 'react';

export default function LiveBeamImpl({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <BorderBeam size="pulse-outside" colorVariant="sunset" theme="dark" strength={0.6} duration={2.4} className={className}>
      {children}
    </BorderBeam>
  );
}
