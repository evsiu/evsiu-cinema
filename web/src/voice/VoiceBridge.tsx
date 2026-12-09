// Polls GET /api/voice/pending while a profile is signed in on a TV, and opens what the speaker asked for ("Alexa, ask evsiu Media
// to play Severance"). Cheap: one tiny request every 4 s, only while the page is visible and not already playing. The server queue
// is empty (and answers instantly) unless Alexa is enabled and linked; commands older than 2 minutes are dropped server-side.
// While the server says Alexa is off (the usual case) a TV asks only every 5 minutes instead of 900 times an hour.
import { useEffect, useRef } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useApp } from '../app/context';
import type { CinemaSource } from '../../../shared/types';
import { planResolution, planVoice, voicePollMs, type VoiceCommand, type VoiceResolution } from './voice';

interface VoiceSource {
  voicePending(): Promise<VoiceCommand[]>;
  /** false once the server said Alexa is off (LiveSource); undefined when unknown */
  voiceEnabled?(): boolean | undefined;
}
const hasVoice = (s: unknown): s is VoiceSource => typeof (s as Partial<VoiceSource>).voicePending === 'function';


export function VoiceBridge() {
  const { source, profile, toast } = useApp();
  const nav = useNavigate();
  const loc = useLocation();
  const playing = loc.pathname.indexOf('/play') === 0;
  const busy = useRef(false);
  const done = useRef<string[]>([]);

  useEffect(() => {
    // TV layouts only (the native Fire TV / Android TV shell, Tizen, a browser opened with ?layout=tv); a laptop tab doesn't poll
    if (!profile || playing || !hasVoice(source) || !document.documentElement.classList.contains('layout-tv')) return;
    const src = source as CinemaSource & VoiceSource;
    let stop = false;
    const tick = async () => {
      if (stop || busy.current || document.visibilityState === 'hidden') return;
      busy.current = true;
      try {
        const list = await src.voicePending();
        for (const c of list) {
          if (done.current.indexOf(c.id) >= 0) continue;
          done.current = done.current.concat(c.id).slice(-20);
          const plan = await planVoice(c, { getTitle: (k, id) => src.getTitle(k, id), getHome: () => src.getHome() });
          if (plan) {
            toast(plan.say, 'ok');
            nav(plan.path);
          } else toast(c.mode === 'play' ? 'Alexa: nothing to play' : 'Alexa: nothing to resume yet', 'err');
          break;
        }
      } catch {
        // offline / signed out: the next tick tries again
      } finally {
        busy.current = false;
      }
    };
    let t: ReturnType<typeof setTimeout> | undefined;
    const loop = () => void tick().finally(() => { if (!stop) t = setTimeout(loop, voicePollMs(src.voiceEnabled?.())); });
    loop();
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [source, profile, playing, nav, toast]);
  return null;
}

/**
 * /voice?q=<what was said> — where the TV shell sends a search / play intent from the system ("play dune" from a voice remote that
 * hands the words to the app, evsiu://play?q=…). Resolves on the server for the signed-in profile and opens the player or Search.
 */
export function VoiceRoute() {
  const { source, toast } = useApp();
  const nav = useNavigate();
  const [qs] = useSearchParams();
  const q = qs.get('q') || '';
  useEffect(() => {
    let off = false;
    const src = source as CinemaSource & { voiceResolve?: (q: string) => Promise<VoiceResolution> };
    if (!q || typeof src.voiceResolve !== 'function') return void nav(q ? `/search?q=${encodeURIComponent(q)}` : '/', { replace: true });
    src.voiceResolve(q).then((r) => planResolution(r, { getTitle: (k, id) => src.getTitle(k, id), getHome: () => src.getHome() })).then((p) => {
      if (off) return;
      toast(p.say, 'info');
      nav(p.path, { replace: true });
    }).catch(() => {
      if (!off) nav(`/search?q=${encodeURIComponent(q)}`, { replace: true });
    });
    return () => {
      off = true;
    };
  }, [q, source, nav, toast]);
  return null;
}
