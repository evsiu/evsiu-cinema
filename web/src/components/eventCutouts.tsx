// Large athlete cutouts for the event pages (batch 13): the tennis featured match, the golf / racing top three, the MMA corners. Pictures come from the signed
// /api/img/portrait route through Face (kids profiles and misses fall back to a team-colour silhouette with initials, same size, so nothing shifts).
// Nothing here is shown for a started event while scores are hidden (a leader is a result); the page decides, these only draw.
import { Face } from './athlete';
import { Badge } from '../pages/sportsHub';
import type { FieldEntry, SportSide } from '../../../shared/sports';
import { ParChip } from './sportMini';

export function Cutout({ s, h = 300 }: { s: Pick<SportSide, 'headshot' | 'name' | 'flag'>; h?: number }) {
  return (
    <span className="ev-cut" data-testid="event-cutout">
      <Face src={s.headshot} name={s.name} height={h} className="ev-cut-img" />
    </span>
  );
}

/** two athletes face to face: cutouts left and right, the names under them, the middle for the set scores or the clock */
export function FaceOff({ a, b, mid, hide, done }: { a: SportSide; b: SportSide; mid: React.ReactNode; hide: boolean; done: boolean }) {
  const win = (s: SportSide) => !hide && done && s.winner;
  return (
    <div className="ev-fo" data-testid="event-faceoff">
      {[a, b].map((s, i) => (
        <div key={i} className={`ev-fo-side ${i ? 'r' : 'l'}${win(s) ? ' win' : ''}`}>
          <Cutout s={s} h={300} />
          <span className="ev-fo-name"><Badge s={{ name: s.name, short: s.short, flag: s.flag }} size={30} /><b>{s.name}</b></span>
          {s.record && <small>{s.record}</small>}
        </div>
      ))}
      <div className="ev-fo-mid">{mid}</div>
    </div>
  );
}

/** the top three of a leaderboard or classification as cutout cards (position, name, to par / gap) */
export function Podium({ field, golf }: { field: FieldEntry[]; golf: boolean }) {
  const top = field.slice(0, field.length >= 5 ? 5 : 3); // the leaders: top five when the field has them
  if (top.length < 3) return null;
  return (
    <div className="ev-pod" data-testid="event-podium" style={{ ['--n' as string]: top.length }}>
      {top.map((f, i) => (
        <div key={f.pos + f.name} className={`ev-pod-c p${i + 1}`}>
          <b className="ev-pod-pos">{f.pos}</b>
          <Cutout s={{ name: f.name, headshot: f.headshot, flag: f.flag }} h={i === 0 ? 300 : 240} />
          <span className="ev-pod-name"><Badge s={{ name: f.name, short: f.name, flag: f.flag }} size={28} />{f.name}</span>
          <em>{golf ? <ParChip value={f.value} /> : f.value ?? ''}</em>
        </div>
      ))}
    </div>
  );
}
