// The texts of the Setup and Software update rows in Settings (Settings.tsx, SetupPage.tsx); their own file so tests can load them
// without the pages
import { plain } from '../../../shared/software-update';

/** Settings › Server › Setup: which services need attention */
export function setupLine(need: string[]): string {
  if (!need.length) return 'Services, keys and storage';
  return `Needs attention: ${need.slice(0, 3).join(', ')}${need.length > 3 ? ` +${need.length - 3}` : ''}`;
}

export interface SoftwareState {
  update?: string;
  current?: string;
  /** kept current by the owner's deploys: there is no updater to talk to */
  deploys?: boolean;
  updating?: boolean;
  failed?: boolean;
}
/** Settings › Software update: always the version, and what is true about it now. A newer release shows even when the last try failed */
export function softwareLine({ update, current, deploys, updating, failed }: SoftwareState): string {
  if (updating) return 'Updating…';
  if (update) return failed ? `Version ${plain(update)} was not installed` : `Version ${plain(update)} is available`;
  if (failed) return 'The last update failed';
  if (!current) return 'Version unknown';
  return `Version ${plain(current)} · ${deploys ? 'Updated automatically' : 'Up to date'}`;
}
