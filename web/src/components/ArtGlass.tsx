// Taliesin, round 11: Frank Lloyd Wright's art glass as a small, reusable motif system. Every piece is decorative
// (aria-hidden), costs one element, and is drawn by CSS only — a repeated SVG tile or a few gradients, no filters, no
// blur, no animation — so it is free on glass-lite TVs. Styles and the art itself: web/src/styles/round11.css.
//
//   <ClerestoryBand />   a thin leaded-glass strip (Robie House / Darwin D. Martin "tree of life" geometry): clear
//                        panes between vertical leads, stacked chevrons, a Cherokee-red jewel, offset squares
//   <SignatureTile />    Wright's red square tile, used as the section-title marker
//   <Cantilever />       a long, low hairline that runs from the content edge past it to the screen edge (the eave)
//
// The leaded "came" focus ring (double hairline with square nodes) is a class, not a component: `.came-ring` on any
// positioned element, or automatically on focused cards (.fx-lift::after) — see round11.css.

export function ClerestoryBand({ className = '' }: { className?: string }) {
  return <span className={`ag-band ${className}`} aria-hidden="true" />;
}

export function SignatureTile({ className = '' }: { className?: string }) {
  return <span className={`sig-tile ${className}`} aria-hidden="true" />;
}

export function Cantilever({ className = '' }: { className?: string }) {
  return <span className={`cantilever ${className}`} aria-hidden="true" />;
}
