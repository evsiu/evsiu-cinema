// The batch 4 modules are separate chunks: a game page loads them only when its sport has data for them, and the initial bundle never carries them.
// While a chunk arrives, a fixed-height placeholder holds the place so nothing below it jumps.
import { lazy, Suspense, type ReactNode } from 'react';

export const LeadTracker = lazy(() => import('./sportScore').then((m) => ({ default: m.LeadTracker })));
export const QuarterBars = lazy(() => import('./sportScore').then((m) => ({ default: m.QuarterBars })));
export const BBZones = lazy(() => import('./sportBasketball').then((m) => ({ default: m.BBZones })));
export const BBBox = lazy(() => import('./sportBasketball').then((m) => ({ default: m.BBBox })));
export const FBField = lazy(() => import('./sportFootball').then((m) => ({ default: m.FBField })));
export const FBDrives = lazy(() => import('./sportFootball').then((m) => ({ default: m.FBDrives })));
export const FBLeaders = lazy(() => import('./sportFootball').then((m) => ({ default: m.FBLeaders })));
export const FBScoring = lazy(() => import('./sportFootball').then((m) => ({ default: m.FBScoring })));
export const MatchRail = lazy(() => import('./sportB5').then((m) => ({ default: m.MatchRail })));
export const LineMovement = lazy(() => import('./sportB5').then((m) => ({ default: m.LineMovement })));
export const PlayoffPicture = lazy(() => import('./playoffPicture'));
export const DepthChart = lazy(() => import('./teamExtras').then((m) => ({ default: m.DepthChart })));
export const InjuryList = lazy(() => import('./teamExtras').then((m) => ({ default: m.InjuryList })));
export const RankBoard = lazy(() => import('./teamExtras').then((m) => ({ default: m.RankBoard })));
export const PowerRating = lazy(() => import('./teamExtras').then((m) => ({ default: m.PowerRating })));
export const PlayerCareer = lazy(() => import('./playerExtras').then((m) => ({ default: m.CareerTab })));
export const PlayerSplitsReal = lazy(() => import('./playerExtras').then((m) => ({ default: m.RealSplits })));
export const PlayerLog = lazy(() => import('./playerExtras').then((m) => ({ default: m.SeasonLog })));

export function Later({ children, h = 9 }: { children: ReactNode; h?: number }) {
  return <Suspense fallback={<div className="gm-panel b4-ph" style={{ minHeight: `${h}rem` }} aria-hidden="true" />}>{children}</Suspense>;
}
