// The Hold-Select options of a sports game tile. Registered by the Sports pages that show game tiles, so the league table
// (shared/sports) loads with them instead of with the first screen.
import { leagueById, teamKey, type SportGame } from '../../../shared/sports';
import { multiviewItem, registerSubtiles, type SubtileItem } from './subtileRegistry';

const sidesOf = (g: SportGame) => (g.sides ?? []).filter((x) => x.teamId);
const gameLabel = (g: SportGame) => (g.sides ? `${g.sides[0].short || g.sides[0].name} v ${g.sides[1].short || g.sides[1].name}` : g.name);

registerSubtiles('sportGame', ({ league, g, carrier }, env) => {
  const out: SubtileItem[] = [];
  const lg = leagueById(league);
  const path = g.sides && lg?.kind === 'match' ? `/sports/game/${encodeURIComponent(league)}/${encodeURIComponent(g.id)}` : g.field || g.bouts ? `/sports/event/${encodeURIComponent(league)}/${encodeURIComponent(g.id)}` : `/sports/league/${encodeURIComponent(league)}`;
  if (carrier && g.state !== 'post') {
    out.push({ id: 'watch', label: g.state === 'in' ? 'Watch live' : 'Watch', hint: carrier.name, icon: 'play', run: () => env.go(`/play/${encodeURIComponent(carrier.id)}?channel=1`) });
    if (g.state === 'in') out.push(...multiviewItem(carrier.id, gameLabel(g), env));
  }
  out.push({ id: 'open', label: g.field || g.bouts ? 'Open event' : 'Open game', hint: gameLabel(g), icon: 'info', run: () => env.go(path) });
  // follow / unfollow each side (team sports with a stable team id; never an athlete field)
  if (lg?.kind === 'match') {
    for (const s of sidesOf(g)) {
      const k = teamKey(league, s.teamId)!;
      const on = env.favoriteTeams.includes(k);
      out.push({
        id: `follow-${s.teamId}`,
        label: on ? `Unfollow ${s.short || s.name}` : `Follow ${s.short || s.name}`,
        icon: on ? 'check' : 'plus',
        run: () => {
          env.setFavoriteTeams(on ? env.favoriteTeams.filter((x) => x !== k) : [...env.favoriteTeams, k]);
          env.toast(on ? `Unfollowed ${s.name}` : `Following ${s.name}`, 'ok');
        },
      });
    }
    out.push({ id: 'league', label: `More ${lg.short}`, icon: 'sports', run: () => env.go(`/sports/league/${encodeURIComponent(league)}`) });
  }
  return out;
});
