// Starts the Liquid Glass manager (imported once by main.tsx). Never allowed to break the app: a TV browser without the observers just keeps the CSS glass.
import { startGlass } from './manager';

try {
  if (typeof document !== 'undefined' && document.body) startGlass();
} catch {
  /* old engine: the flat CSS glass stays */
}
