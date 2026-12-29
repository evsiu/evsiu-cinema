// The bars on Settings › Setup and Software update for the long jobs the updater runs (deploy/home/updater.sh progress()): an update, the
// services being connected after one, a Usenet provider or storage change. One small file per job in its folder.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseProgress, type JobProgress } from '../../../shared/progress';

export type JobId = 'update' | 'finish' | 'provider' | 'storage';

/** the job's bar while it runs; undefined when it isn't running (or its updater stopped mid-job long ago) */
export function readJob(dir: string, job: JobId, now = Date.now()): JobProgress | undefined {
  try {
    return parseProgress(JSON.parse(readFileSync(join(dir, `progress-${job}.json`), 'utf8')), now);
  } catch {
    return undefined;
  }
}
