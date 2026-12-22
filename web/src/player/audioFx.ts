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
  /** one, or one per pair of speakers on a surround output */
  comps: DynamicsCompressorNode[];
  gain: GainNode;
  /** what only passes sound on, to take apart at the end */
  wires: AudioNode[];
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
    const gain = ctx.createGain();
    src.connect(hp).connect(peak);
    const comps: DynamicsCompressorNode[] = [];
    const wires: AudioNode[] = [];
    if (ctx.destination.maxChannelCount >= 6) {
      // A compressor takes two channels at most and a page's output is stereo until told otherwise: a 5.1 film lost its surround and its
      // bass channel as soon as an effect was on. So each pair of speakers gets its own, and the output is opened up to 5.1.
      ctx.destination.channelCount = 6;
      const spread = ctx.createGain();
      spread.channelCount = 6;
      spread.channelCountMode = 'explicit';
      spread.channelInterpretation = 'speakers';
      const split = ctx.createChannelSplitter(6);
      const merge = ctx.createChannelMerger(6);
      peak.connect(spread).connect(split);
      for (const first of [0, 2, 4]) {
        const pair = ctx.createChannelMerger(2);
        const comp = ctx.createDynamicsCompressor();
        const apart = ctx.createChannelSplitter(2);
        for (const k of [0, 1]) {
          split.connect(pair, first + k, k);
          apart.connect(merge, k, first + k);
        }
        pair.connect(comp).connect(apart);
        comps.push(comp);
        wires.push(pair, apart);
      }
      merge.connect(gain);
      wires.push(spread, split, merge);
    } else {
      const comp = ctx.createDynamicsCompressor();
      peak.connect(comp).connect(gain);
      comps.push(comp);
    }
    gain.connect(ctx.destination);
    const g: Graph = { ctx, src, hp, peak, comps, gain, wires };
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
  for (const n of [g.src, g.hp, g.peak, ...g.comps, ...g.wires, g.gain]) n.disconnect();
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
  for (const c of g.comps) {
    c.threshold.value = s.night ? -30 : boost > 1 ? -10 : 0;
    c.knee.value = s.night ? 12 : boost > 1 ? 8 : 0;
    c.ratio.value = s.night ? 10 : boost > 1 ? 3 : 1;
    c.attack.value = 0.004;
    c.release.value = 0.25;
  }
  g.gain.gain.value = (s.night ? 1.6 : 1) * boost;
  (window as unknown as { __evsiuAudio?: unknown }).__evsiuAudio = {
    dialogue: s.dialogue,
    night: s.night,
    peakGainDb: g.peak.gain.value,
    ratio: g.comps[0]!.ratio.value,
    state: g.ctx.state,
  };
  return true;
}
