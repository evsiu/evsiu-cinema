// the small part of people.ts the first-load bundle needs (type-ahead rows), kept apart so the rest stays in the lazy pages
import type { RoleLabel } from './people';

/** a TMDB known_for_department -> the label a person with no credits loaded yet (a search hit) is shown with */
export function labelOfDepartment(dept: string | undefined): RoleLabel {
  switch ((dept ?? '').toLowerCase()) {
    case 'directing': return 'Director';
    case 'writing': return 'Writer';
    case 'production': return 'Producer';
    case 'sound': return 'Composer';
    case 'camera': return 'Cinematographer';
    case 'editing': return 'Editor';
    case 'visual effects': return 'Visual effects';
    case 'costume & make-up': return 'Makeup & hair';
    case 'art': return 'Production design';
    case 'crew': return 'Crew';
    default: return 'Actor';
  }
}

/** "Actor, Director" (or "Composer") for a person card; `roles` when the server computed them, else TMDB's department */
export function personKicker(p: { roles?: string[]; knownFor?: string }): string {
  if (p.roles?.length) return p.roles.slice(0, 2).join(', ');
  return labelOfDepartment(p.knownFor);
}
