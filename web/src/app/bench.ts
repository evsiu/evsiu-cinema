// The open page measures itself on the TV it runs on (test mode, command "bench"; the Zidoo has no devtools, and a PC's software
// drawing says little about its graphics chip). It presses the arrows by itself, first with everything as it is, then with one kind of
// drawing switched off at a time, and posts the frame gaps of each round to the BFF log (what "bench"): the round that gets much
// smoother names what the time goes to. Nothing stays changed: the styles go away at the end, a real key press stops it.
import { summarise } from './jankProbe';
import { sendClientLog } from './crumbs';

const all = (s: string) => `*,*::before,*::after{${s}}`;
/** what is switched off in each round; "as is" comes back in between, because a TV gets slower and faster by itself */
export const ROUNDS: [string, string][] = [
  ['first', ''],
  ['as is', ''],
  ['no animation', all('animation:none!important')],
  ['no transition', all('transition:none!important')],
  ['no hero', '.hero{visibility:hidden!important}'],
  ['no video', 'video{display:none!important}'],
  ['as is', ''],
  ['no bar', '.tabbar-wrap{display:none!important}'],
  ['no shadow', all('box-shadow:none!important;text-shadow:none!important;filter:none!important')],
  ['no mask', all('mask-image:none!important;-webkit-mask-image:none!important')],
  ['no corners', all('border-radius:0!important')],
  ['no pictures', 'img{visibility:hidden!important}'],
  ['nothing', '#root *{visibility:hidden!important}'],
  ['as is', ''],
];

const CODE: Record<string, number> = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
const WALK: [string, string, number][] = [['down', 'ArrowDown', 4], ['side', 'ArrowRight', 3], ['side', 'ArrowLeft', 3], ['up', 'ArrowUp', 4]];
const GAP_MS = 620;

let running = false;

export async function runBench(rounds = ROUNDS, gap = GAP_MS): Promise<Record<string, string> | null> {
  if (running) return null;
  running = true;
  let stop = false;
  const real = (e: KeyboardEvent) => { if (e.isTrusted) stop = true; };
  window.addEventListener('keydown', real, true);
  const css = document.head.appendChild(document.createElement('style'));
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const out: Record<string, string> = {};
  try {
    for (let i = 0; i < rounds.length && !stop; i++) {
      const [name, rule] = rounds[i]!;
      css.textContent = rule;
      await wait(gap);
      const got: Record<string, number[]> = { down: [], side: [], up: [] };
      for (const [dir, key, times] of WALK) {
        for (let n = 0; n < times && !stop; n++) {
          let last = 0;
          let on = true;
          const tick = (t: number) => { if (last) got[dir]!.push(t - last); last = t; if (on) requestAnimationFrame(tick); };
          requestAnimationFrame(tick);
          for (const type of ['keydown', 'keyup']) {
            const init = { key, code: key, keyCode: CODE[key], which: CODE[key], bubbles: true, cancelable: true };
            (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent(type, init as KeyboardEventInit));
          }
          await wait(gap);
          on = false;
        }
      }
      // per direction: average gap / 95 % gap / share over 25 ms
      out[`${i} ${name}`] = Object.entries(got).map(([d, f]) => { const s = summarise([], f); return `${d} ${Math.round(f.reduce((a, b) => a + b, 0) / Math.max(1, f.length))}/${s.frameP95}/${s.over25}`; }).join(' ');
    }
  } finally {
    css.remove();
    window.removeEventListener('keydown', real, true);
    running = false;
  }
  sendClientLog('bench', { at: location.pathname, stopped: stop, dpr: devicePixelRatio, cls: document.documentElement.className.slice(0, 120), ...out });
  return out;
}
