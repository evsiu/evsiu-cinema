// Model parameters bound to the pure functions of shared/models.ts, plus the game-level assembly (server/src/sports/models/game.ts).
// Parameter files (server/src/models/params/*.json) come from the offline study (models-report 2026-11-04); each carries its own "model" id.
// Verdicts from the study that this module encodes:
//   NBA / NHL / MLB / soccer in-play win probability: ship with caveat (labelled est.)       NFL: failed calibration, ESPN's own series is used
//   soccer shot xG: ship with caveat (est.)                                                   Elo: soccer + MLB with caveat; NBA / NFL rank only; NHL not shipped
import * as M from '../../../../shared/models';
import nbaP from './params/nba_wp.json';
import nhlP from './params/nhl_wp.json';
import mlbP from './params/mlb_wp.json';
import soccerP from './params/soccer_wp.json';
import xgSoccerP from './params/xg_soccer.json';
import eloNba from './params/elo_nba.json';
import eloNfl from './params/elo_nfl.json';
import eloMlb from './params/elo_mlb.json';
import eloNhl from './params/elo_nhl.json';
import eloSoccer from './params/elo_soccer.json';

export const ELO = { nba: eloNba, nfl: eloNfl, mlb: eloMlb, nhl: eloNhl, soccer: eloSoccer } as const;

export const wpNba = (diff: number, tMin: number, homeSpread?: number): number => M.wpNba(nbaP, diff, tMin, homeSpread);
export const wpNhl = (diff: number, minLeft: number, pregameHome?: number): number => M.wpNhl(nhlP, diff, minLeft, pregameHome);
export const wpMlb = (inning: number, top: boolean, outs: number, bases: number, diff: number): number => M.wpMlb(mlbP, inning, top, outs, bases, diff);
export const wpSoccer = (minute: number, diff: number): [number, number, number] => M.wpSoccer(soccerP, minute, diff);
export const xgSoccer = (s: M.SoccerShot): number => M.xgSoccer(xgSoccerP, s);
export * from '../../../../shared/models';
