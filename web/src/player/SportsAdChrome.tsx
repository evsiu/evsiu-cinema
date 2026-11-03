// The broadcast-style parts drawn over a sports ad: corner icon, lower-third, banner strip (or the L-bar's bottom row) and the stinger
// that wipes over the cut. Positions come from shared/sports-ad-layout.ts, timings from shared/sports-ads.ts chromeScript. Only transform and
// opacity change (CSS transitions / one keyframe animation): Chromium 85 on a Fire TV has no budget for filters or layout animation.
import type { CSSProperties } from 'react';
import type { LayoutOut, Rect } from '../../../shared/sports-ad-layout';
import { onAt, type BannerVariant, type ChromeScript } from '../../../shared/sports-ads';

const px = (r: Rect): CSSProperties => ({ left: r.x, top: r.y, width: r.w, height: r.h });

export function SportsAdChrome({ out, script, ms, sponsor, variant, slotKey, foot }: {
  out: LayoutOut; script: ChromeScript; /** ms into the creative on screen */ ms: number; sponsor: string; variant: BannerVariant;
  /** changes with every creative: re-runs the stinger */ slotKey: string; /** "Back to live in 0:42" */ foot?: string;
}) {
  const row = out.layout === 'lbar';
  return (
    <div className="sa-layer" data-testid="sa-layer" data-layout={out.layout} data-variant={variant}>
      {script.stinger && <div key={slotKey} className="sa-stinger" style={{ animationDuration: `${script.stinger.dur}ms` }} data-testid="sa-stinger"><span>{sponsor}</span></div>}
      {script.bug && out.bug && <div className="sa-bug" style={px(out.bug)} data-testid="sa-bug" aria-hidden="true">AD</div>}
      {out.lowerThird && script.lowerThird && (
        <div className={`sa-lt${onAt(script.lowerThird, ms) ? ' on' : ''}`} style={px(out.lowerThird)} data-testid="sa-lowerthird"><small>Brought to you by</small><b>{sponsor}</b></div>
      )}
      {out.banner && script.banner && (
        <div className={`sa-banner sa-v-${variant}${row ? ' row' : ''}${row || onAt(script.banner, ms) ? ' on' : ''}`} style={px(out.banner)} data-testid="sa-banner">
          <b>{sponsor}</b>{row && foot ? <span>{foot}</span> : <span>Sponsor</span>}
        </div>
      )}
    </div>
  );
}
