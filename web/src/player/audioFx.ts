// "Enhance Dialogue" and "Reduce Loud Sounds" on the Web Audio API.
// The graph is only built the first time an effect is switched on: createMediaElementSource reroutes the element's
// audio for good, and on passthrough paths (E-AC-3/TrueHD bitstreamed to a soundbar) there is no PCM to process, so
// the player disables both toggles there (audioEffectsAvailable in shared/quality/caps.ts explains why).
//
//   source → highpass 90 Hz (dialogue only) → peaking 2.8 kHz +7 dB (dialogue) → compressor (loud sounds) → gain → out
// Each stage is bypassed by setting it neutral, so toggling never re-wires the graph (no clicks).

export interface AudioFxState {
  dialogue: boolean;
  night: boolean;
  /** make-up gain for quiet sources (live channels on a TV): >1 raises the level, with the compressor catching peaks */
  boost?: number;
}

interface Graph {
  ctx: AudioContext;
  src: MediaElementAudioSourceNode;
  hp: BiquadFilterNode;
  peak: BiquadFilterNode;
  comp: DynamicsCompressorNode;
  gain: GainNode;
}

const graphs = new WeakMap<HTMLMediaElement, Graph>();
/** an element can only ever have one source node: kept, so a released element can be wired up again */
const sources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();
/** one context for every player: each session, zap and episode has its own <video>, and a context per <video> was never closed (each keeps
 *  an audio thread running). Safari also only lets a context start from a tap, so the one that is already running is the one to keep */
let shared: AudioContext | null = null;
let live = 0;

function build(el: HTMLMediaElement): Graph | null {
  const existing = graphs.get(el);
  if (existing) return existing;
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  try {
    const ctx = shared && shared.state !== 'closed' ? shared : (shared = new Ctx());
    const src = sources.get(el) ?? ctx.createMediaElementSource(el);
    sources.set(el, src);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    const peak = ctx.createBiquadFilter();
    peak.type = 'peaking';
    peak.frequency.value = 2800;
    peak.Q.value = 0.9;
    const comp = ctx.createDynamicsCompressor();
    const gain = ctx.createGain();
    src.connect(hp).connect(peak).connect(comp).connect(gain).connect(ctx.destination);
    const g = { ctx, src, hp, peak, comp, gain };
    graphs.set(el, g);
    live++;
    return g;
  } catch {
    return null;
  }
}

/** the player is gone: its nodes go, and the audio thread rests until the next player wants an effect */
export function releaseAudioFx(el: HTMLMediaElement): void {
  const g = graphs.get(el);
  if (!g) return;
  graphs.delete(el);
  for (const n of [g.src, g.hp, g.peak, g.comp, g.gain]) n.disconnect();
  if (--live === 0) setTimeout(() => live === 0 && void g.ctx.suspend().catch(() => {}), 1000);
}

export function applyAudioFx(el: HTMLMediaElement, s: AudioFxState): boolean {
  if (!s.dialogue && !s.night && !((s.boost ?? 1) > 1) && !graphs.has(el)) return true; // nothing to do, keep the native path
  const g = build(el);
  if (!g) return false;
  void g.ctx.resume().catch(() => {});
  g.hp.frequency.value = s.dialogue ? 90 : 10;
  g.peak.gain.value = s.dialogue ? 7 : 0;
  // night mode: strong compression with make-up gain; otherwise effectively off
  const boost = Math.max(1, s.boost ?? 1);
  // boost without night mode: a gentle limiter (threshold -10 dB, 3:1) so the extra level never clips on a loud ad or a shout
  g.comp.threshold.value = s.night ? -30 : boost > 1 ? -10 : 0;
  g.comp.knee.value = s.night ? 12 : boost > 1 ? 8 : 0;
  g.comp.ratio.value = s.night ? 10 : boost > 1 ? 3 : 1;
  g.comp.attack.value = 0.004;
  g.comp.release.value = 0.25;
  g.gain.gain.value = (s.night ? 1.6 : 1) * boost;
  (window as unknown as { __evsiuAudio?: unknown }).__evsiuAudio = {
    dialogue: s.dialogue,
    night: s.night,
    peakGainDb: g.peak.gain.value,
    ratio: g.comp.ratio.value,
    state: g.ctx.state,
  };
  return true;
}
