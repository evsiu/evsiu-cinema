// Start-up with the values saved on Settings › Setup. A saved value that keeps the server from starting (a required key
// cleared, a pair half filled in) must not leave the app in a restart loop with no way back to the page that fixes it:
// the server then starts with its own values and Settings › Setup says what happened.
import { loadConfig, type Config } from '../config';
import { applySavedKeys, restoreBootEnv } from './store';

export function loadConfigWithSetup(env: NodeJS.ProcessEnv = process.env): { cfg: Config; fromSetup: string[]; fallback?: string } {
  const fromSetup = applySavedKeys(env);
  try {
    return { cfg: loadConfig(env), fromSetup };
  } catch (e) {
    if (!fromSetup.length) throw e;
    const problem = (e as Error).message;
    restoreBootEnv(problem, env);
    return { cfg: loadConfig(env), fromSetup: [], fallback: problem };
  }
}
