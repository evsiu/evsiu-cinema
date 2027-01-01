// Settings (code-split: not needed for first paint).
import { onTestMode, testModeUntil, toggleTestMode } from '../app/testMode';
import { perfLine as launchPerfLine } from '../app/perfmetrics';
import { subtitleMode } from '../../../shared/title-prefs';
import { PickRow } from '../components/PickRow';
import { LANGUAGES, SUB_LANGUAGES } from '../../../shared/lang-options';
import { Fragment, lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { ATTRIBUTION } from '../../../shared/catalog/services';
import type { MockSource } from '../data/mock/MockSource';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { LINE_PROFILES, type LineProfile } from '../../../shared/quality/smartstart';
import { STREAMING_QUALITIES, qualityDataPerHour, qualityLabel } from '../../../shared/quality/caps';
import type { CatalogCoverage, CinemaSource, Settings } from '../../../shared/types';
import { formatClock } from '../../../shared/resume';
import { describeAge } from '../../../shared/resume-guard';
import { lastReport, pending } from '../data/progress-queue';
import { useApp } from '../app/context';
import { isTvLayout } from '../app/layout';
import { applyGlassMode, refreshGlass } from '../app/glass';
import { fastMode, setFast, useFast } from '../app/fast';
import { FX_LABEL, FX_PREFS, currentFx, loadFxPref, setFxPref, type FxPref } from '../app/fx';
import { HOLD_SPEEDS } from '../nav/hold';
import { setHoldMs } from '../nav/holdKeys';
import { normalizeHoldMs } from '../../../shared/hold';
import { forgetServer, savedServer } from '../app/savedServer';
import { setupLine, softwareLine } from './setupLine';
import { useSetupHealth, type SetupHealth } from './useSetupHealth';
import { Icon } from '../components/Icon';
import { isTvClient } from '../art/loader';
import '../styles/sports.css';
import '../styles/about-sheet.css'; // the About page's build table
import '../styles/settings-calm.css';
import '../styles/settings-glass.css';
import { doesFocusableExist, Focusable, FocusSection, getCurrentFocusKey, nextFocusKey, setFocus, useBackHandler, useInitialFocus } from '../nav/spatial';
import { dirOfKey } from '../nav/keys';
import { useRewriteAddress } from '../nav/rewrite';
import { scrollTo as glideTo } from '../nav/scrollAnim';
import { FieldRow } from '../components/FieldRow';
import { ProfileAvatar } from '../components/Avatar';
import { notificationPath } from '../../../shared/links';
import { VoiceSettings } from '../voice/VoiceSettings';
import { StatsSection } from './StatsSection';
import { TilesSection } from './TilesSection';
import { CantGetSection } from './CantGetSection';
import { AdLibrary } from './AdLibrary';
import { InstallSection } from './InstallSection';
import { perfLine } from '../nav/perfLine';
import { perfReset } from '../nav/perfProbe';
import { swarmBudgetLine } from '../fx/tvBudget';
import { buildDiffers, fetchServerBuild, loadedBuild } from '../app/updateCheck';
import type { BuildReport } from '../../../shared/api';
import { SOUND_CHOICES, fetchAppUpdate, hasNativeUpdates, inNativeShell, nativeCheckUpdates, nativeDebugProbe, nativeSound, nativeVersion, shownVersion, setNativeDebugProbe, setNativeSound, type AppUpdateStatus, type SoundChoice } from '../native/bridge';
import { adsPerBreak } from '../player/ads';
import { inWebOsShell, webOsChangeServer } from '../native/webos';
import { TV_SOUND_CHOICES, setTvSound, tvSound, tvWebSoundAvailable } from '../quality/tvSound';
// the round-5 sections (sharing / invites, history, storage, security) are their own chunk, loaded when their category opens
const profiles5 = () => import('./profiles5');
const SharingSection = lazy(() => profiles5().then((m) => ({ default: m.SharingSection })));
const HistorySection = lazy(() => profiles5().then((m) => ({ default: m.HistorySection })));
const StorageSection = lazy(() => profiles5().then((m) => ({ default: m.StorageSection })));
const SecuritySection = lazy(() => profiles5().then((m) => ({ default: m.SecuritySection })));

const BreakAudit = lazy(() => import('./profiles5').then((m) => ({ default: m.BreakAuditSection })));

const SETTING_OPTS: { key: keyof Settings; label: string; opts: { v: Settings[keyof Settings]; label: string }[] }[] = [
  { key: 'theme', label: 'Theme', opts: [{ v: 'night', label: 'Night' }, { v: 'day', label: 'Day' }, { v: 'system', label: 'Automatic' }] },
  { key: 'quality', label: 'Streaming quality', opts: STREAMING_QUALITIES.map((v) => ({ v, label: qualityLabel(v) })) },
  { key: 'autoplayNext', label: 'Autoplay next episode', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'askResume', label: 'Ask before resuming', opts: [{ v: false, label: 'Off' }, { v: true, label: 'On' }] },
  { key: 'autoplayPreviews', label: 'Autoplay previews', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'previewSound', label: 'Preview sound', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'previewVolumeMode', label: 'Preview volume', opts: [{ v: 'match', label: 'Match playback' }, { v: 'custom', label: 'Custom' }] },
  { key: 'previewVolume', label: 'Volume', opts: [20, 40, 60, 80, 100].map((v) => ({ v, label: `${v} %` })) },
  { key: 'stillWatchingAfter', label: '“Still watching?” after', opts: [{ v: 2, label: '2 episodes' }, { v: 3, label: '3 episodes' }, { v: 5, label: '5 episodes' }, { v: 99, label: 'Never' }] },
  // per profile; any title's page can override them for that title (shared/title-prefs.ts)
  { key: 'defaultAudioLang', label: 'Your language', opts: LANGUAGES.map((l) => ({ v: l.code, label: l.label })) },
  // the original-language rule (shared/title-prefs.ts): any title's page can still change audio / subtitles for that title
  { key: 'originalLanguage', label: 'Play in original language', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'extraAudioLang', label: 'Extra audio language', opts: [{ v: 'off', label: 'Off' }, ...LANGUAGES.map((l) => ({ v: l.code, label: l.label }))] },
  { key: 'subtitleMode', label: 'Subtitles', opts: [{ v: 'needed', label: 'Only when I need them' }, { v: 'always', label: 'Always' }, { v: 'off', label: 'Off' }] },
  { key: 'defaultSubtitleLang', label: 'Subtitle language', opts: [{ v: 'off', label: 'Your language' }, ...SUB_LANGUAGES.map((l) => ({ v: l.code, label: l.label }))] },
  { key: 'subtitleSize', label: 'Subtitle size', opts: [{ v: 'small', label: 'Small' }, { v: 'medium', label: 'Medium' }, { v: 'large', label: 'Large' }] },
  { key: 'subtitleStyle', label: 'Subtitle style', opts: [{ v: 'plain', label: 'Plain' }, { v: 'shadow', label: 'Shadow' }, { v: 'box', label: 'Boxed' }] },
  { key: 'prepareNext', label: 'Prepare the next episode', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'prewarm', label: 'Load Continue Watching early', opts: [{ v: false, label: 'Off' }, { v: true, label: 'On' }] },
  { key: 'downloadKeepDays', label: 'Downloads expire', opts: [7, 14, 30].map((v) => ({ v, label: `${v} days` })) },
  { key: 'downloadAfterPlayHours', label: 'After you start watching', opts: [{ v: 48, label: '2 days' }, { v: 168, label: '7 days' }] },
  { key: 'ads', label: 'Your own ads', opts: [{ v: false, label: 'Off' }, { v: true, label: 'On' }] },
  { key: 'adsOverLive', label: 'Cover live TV breaks', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'adsPre', label: 'Ad before playing', opts: [{ v: 0, label: 'Off' }, { v: 1, label: 'On' }] },
  { key: 'adsEvery', label: 'Ad breaks', opts: [{ v: 0, label: 'Never' }, { v: -1, label: 'Automatic' }, ...[10, 20, 30, 45].map((v) => ({ v, label: `${v} min` }))] },
  { key: 'adsPerBreak', label: 'Ads per break', opts: [1, 2, 3].map((v) => ({ v, label: String(v) })) },
  { key: 'seasonalDecor', label: 'Seasonal decorations', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'glass', label: 'Glass effects', opts: [{ v: 'auto', label: 'Automatic' }, { v: 'full', label: 'Full' }, { v: 'lite', label: 'Lite' }] },
  { key: 'sportsV2', label: 'Simple Sports page', opts: [{ v: false, label: 'Off' }, { v: true, label: 'On' }] },
  { key: 'spoilerFree', label: 'Scores', opts: [{ v: true, label: 'Hidden' }, { v: false, label: 'Shown' }] },
  { key: 'sportsOdds', label: 'Betting odds', opts: [{ v: false, label: 'Off' }, { v: true, label: 'On' }] },
  { key: 'sportsWinProb', label: 'Win probability', opts: [{ v: false, label: 'Off' }, { v: true, label: 'On' }] },
  { key: 'liveSaveQuality', label: 'Saved games quality', opts: [{ v: 'best', label: 'Best' }, { v: '1080', label: '1080p' }, { v: '720', label: '720p' }, { v: '540', label: '540p' }, { v: '360', label: '360p' }] },
];

const MOCK_OPTS: typeof SETTING_OPTS = [
  { key: 'mockLine', label: 'Simulated connection', opts: (Object.keys(LINE_PROFILES) as LineProfile[]).map((k) => ({ v: k, label: LINE_PROFILES[k].label })) },
];

/** Streaming quality's line follows the choice: what it does, and at a fixed step about how much data an hour uses */
function qualityHint(q: string): string {
  if (q === 'original') return 'Full quality, even away from home';
  const gb = qualityDataPerHour(q);
  return gb ? `Up to about ${gb} an hour` : 'Auto plays the best this device handles';
}

/** one short line each, only where the name alone doesn't say it */
const HINTS: Record<string, string> = {
  previewVolumeMode: 'On this device only',
  prepareNext: 'Loads one episode ahead',
  prewarm: 'So those titles start at once',
  originalLanguage: 'The language each one was made in',
  extraAudioLang: 'Ready on new titles before you press play',
  ads: 'Plays the videos in Your ads',
  adsOverLive: 'Only on channels that mark their breaks',
  adsEvery: 'Films and episodes only',
  sportsV2: 'Just the leagues and their live games',
  spoilerFree: 'Reveal them on each game',
  sportsOdds: 'Hidden while scores are hidden',
  sportsWinProb: 'Hidden while scores are hidden',
  downloadKeepDays: 'Unwatched downloads renew when online',
  liveSaveQuality: 'For Start from beginning. Live stays full quality',
};
/** switches a TV keeps for itself (shared/previewVolume.ts) */
const TV_OWN = new Set<string>(['autoplayPreviews', 'previewSound']);
const GROUPS: { title: string; keys: string[] }[] = [
  { title: 'Playback', keys: ['quality', 'autoplayNext', 'askResume', 'stillWatchingAfter', 'prepareNext', 'prewarm'] },
  { title: 'Language & subtitles', keys: ['defaultAudioLang', 'originalLanguage', 'subtitleMode', 'defaultSubtitleLang', 'extraAudioLang', 'subtitleSize', 'subtitleStyle'] },
  { title: 'Previews', keys: ['autoplayPreviews', 'previewSound', 'previewVolumeMode', 'previewVolume'] },
  { title: 'Appearance', keys: ['theme', 'glass', 'seasonalDecor'] },
  { title: 'Downloads', keys: ['downloadKeepDays', 'downloadAfterPlayHours'] },
  { title: 'Sports', keys: ['sportsV2', 'spoilerFree', 'sportsOdds', 'sportsWinProb', 'liveSaveQuality'] },
  { title: 'Ads', keys: ['ads', 'adsOverLive', 'adsPre', 'adsEvery', 'adsPerBreak'] },
];
/** the options in titled groups; anything not named above lands in a last group so a new setting is never hidden */
function groupedOpts(mock: boolean, kids: boolean, st: Settings) {
  const all = [...SETTING_OPTS, ...(mock ? MOCK_OPTS : [])];
  const used = new Set(GROUPS.flatMap((g) => g.keys));
  // follow-up rows appear only when the switch above them is on, so the list stays short
  const hidden = new Set<string>([
    ...(st.autoplayPreviews === false ? ['previewSound', 'previewVolumeMode', 'previewVolume'] : []),
    ...(st.previewSound === false ? ['previewVolumeMode', 'previewVolume'] : []),
    ...(st.previewVolumeMode !== 'custom' ? ['previewVolume'] : []),
    ...(!st.ads ? ['adsOverLive', 'adsPre', 'adsEvery', 'adsPerBreak'] : []),
    // which language they are in matters only when they are always on (otherwise: yours)
    ...(subtitleMode(st) !== 'always' ? ['defaultSubtitleLang'] : []),
  ]);
  const groups = GROUPS.map((g) => ({ title: g.title, items: g.keys.filter((k) => !hidden.has(k)).map((k) => all.find((o) => o.key === k)).filter((o): o is (typeof all)[number] => !!o) }));
  const rest = all.filter((o) => !used.has(o.key));
  if (rest.length) groups.push({ title: mock ? 'Demo' : 'Other', items: rest });
  // market data is never offered on a kids profile
  return groups.filter((g) => !(kids && g.title === 'Downloads')).map((g) => (kids && g.title === 'Sports' ? { ...g, items: g.items.filter((o) => o.key === 'spoilerFree') } : g)).filter((g) => g.items.length);
}

const groupId = (t: string) => `group-${t.toLowerCase().replace(/[^a-z]+/g, '-')}`;

/** a row that shows or hides the detail under it (diagnostics, admin tools): kept closed so the page reads short */
function Disclosure({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <FocusSection focusKey={`SET-more-${id}`} className="settings-list">
        <Focusable className="setting" focusKey={`SET-${id}`} onEnter={() => setOpen((o) => !o)} testId={`settings-${id}`} label={`${label}: ${open ? 'shown' : 'hidden'}`}>
          <span>{label}</span>
          <span className="setting-val">
            {open ? 'Hide' : 'Show'} <Icon name={open ? 'chevronDown' : 'chevronRight'} size={16} />
          </span>
        </Focusable>
      </FocusSection>
      {open && <div className="settings-detail" data-testid={`settings-${id}-body`}>{children}</div>}
    </>
  );
}

const SOUND_LABEL: Record<SoundChoice, string> = { auto: 'Auto', best: 'Best', dd: 'Dolby Digital 5.1', pcm: 'PCM' };
const SOUND_HINT: Record<SoundChoice, string> = {
  auto: 'Best, or Dolby Digital 5.1 if the sound stutters',
  best: 'Atmos, DD+ and TrueHD when the soundbar takes them',
  dd: 'Try this if the rear speakers crackle',
  pcm: 'Decoded on this TV',
};

/** the TV app's update status for this page: the installed version, and a newer build on the server (null outside the TV app) */
function useAppUpdate(): AppUpdateStatus | null {
  const [st, setSt] = useState<AppUpdateStatus | null>(() => {
    return inNativeShell() ? { installed: shownVersion(nativeVersion()), ready: false, available: null } : null;
  });
  useEffect(() => {
    if (!inNativeShell()) return;
    const ac = new AbortController();
    void fetchAppUpdate(ac.signal).then((r) => r && !ac.signal.aborted && setSt(r));
    return () => ac.abort();
  }, []);
  return st;
}

/**
 * The app update row (TV app only). Apps with "update:1" open their own update card (check, Update now, Install); an older
 * app cannot be driven from here, so the row says where its update lives (Menu on Who's watching) and takes you there.
 */
function UpdateRow({ st, focusKey, testId }: { st: AppUpdateStatus; focusKey: string; testId: string }) {
  const nav = useNavigate();
  const direct = hasNativeUpdates();
  const ver = st.installed ? `Version ${st.installed}` : '';
  const hint = !direct
    ? 'On Who’s watching, press Menu ☰, then Check for updates'
    : st.available
      ? `Version ${st.available} is ready`
      : st.ready ? 'A newer build is ready' : ver;
  return (
    <Focusable
      focusKey={focusKey}
      className={`setting${st.ready ? ' setting-update-ready' : ''}`}
      testId={testId}
      onEnter={direct ? nativeCheckUpdates : () => nav('/profiles')}
      label={st.ready ? 'Update available' : 'Check for updates'}
    >
      <span className="setting-label">
        {st.ready ? 'Update available' : 'Check for updates'}
        {hint && <small>{hint}</small>}
      </span>
      <span className="setting-val">
        {st.ready && direct ? 'Update' : null} <Icon name="chevronRight" size={16} />
      </span>
    </Focusable>
  );
}

/** This TV (the Android TV / Fire TV app only): Soundbar audio and app updates, the same choices as the player's Info panel and Menu on Who's watching */
/** the Zidoo's debugging check (Edison's box only): does the box's own debugging service answer the app? Read-only, switchable */
function DebugProbeRow() {
  const [state, setState] = useState(nativeDebugProbe);
  const on = state !== 'off';
  const label = !on ? 'Off' : state === 'pending' || !state ? 'On' : `On · ${state === 'silent' ? 'no answer' : state === 'closed' ? 'not running' : state}`;
  return (
    <Focusable
      className="setting"
      testId="debug-probe"
      focusKey="SET-debug-probe"
      onEnter={() => {
        setNativeDebugProbe(!on);
        setState(on ? 'off' : 'pending'); // (what was asked for: the Zidoo's app answers from a copy that is one call old)
      }}
    >
      <span>Debugging check</span>
      <span className="setting-val">{label}</span>
    </Focusable>
  );
}

/** Test mode (app/testMode.ts): for an hour, an admin can open a screen or start a title on this device to check it from afar */
function TestModeRow() {
  const { source, toast } = useApp();
  const [until, setUntil] = useState(testModeUntil);
  useEffect(() => onTestMode(setUntil), []);
  const label = until ? `On until ${new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Off';
  return (
    <Focusable
      className="setting"
      testId="test-mode"
      focusKey="SET-test-mode"
      onEnter={() => void toggleTestMode(source).catch(() => toast("Couldn't change test mode. Try again.", 'err'))}
    >
      <span>Test mode</span>
      <span className="setting-val">{label}</span>
    </Focusable>
  );
}

const webHint = (v: SoundChoice) => (v === 'best' ? 'Atmos and DD+ when the soundbar takes them' : SOUND_HINT[v]);

function ThisTvSection({ update, heading = true }: { update: AppUpdateStatus | null; heading?: boolean }) {
  const [sound, setSound] = useState(nativeSound);
  // LG / Samsung (the TV's own engine): the manual choice, kept on this TV (quality/tvSound.ts)
  const [webSound, setWebSound] = useState(() => (!sound && tvWebSoundAvailable() ? tvSound() : null));
  const address = import.meta.env.VITE_SERVER_SETUP === '1' ? (savedServer() ?? '—') : inWebOsShell() ? location.origin : null;
  if (!sound && !update && !webSound && !address) return null;
  return (
    <section className="settings-section" id="this-tv" data-testid="this-tv">
      {heading && <h2 className="row-title">This TV</h2>}
      <FocusSection focusKey="SETTINGS-this-tv" className="settings-list">
        {update && <UpdateRow st={update} focusKey="SET-update" testId="setting-update" />}
        {sound && (
          <PickRow
            id="sound"
            label="Soundbar audio"
            hint={sound.choice === 'auto' && sound.fallback ? 'Using Dolby Digital 5.1 after stutters' : SOUND_HINT[sound.choice]}
            options={SOUND_CHOICES.map((v) => ({ v, label: SOUND_LABEL[v], hint: SOUND_HINT[v] }))}
            value={sound.choice}
            onPick={(next) => {
              setNativeSound(next);
              setSound({ choice: next, fallback: false }); // never read back: the Zidoo's app would answer with the choice before this one, so it could not be changed there
            }}
          />
        )}
        {webSound && (
          <PickRow
            id="sound"
            label="Soundbar audio"
            hint={webHint(webSound)}
            options={TV_SOUND_CHOICES.map((v) => ({ v, label: SOUND_LABEL[v], hint: webHint(v) }))}
            value={webSound}
            onPick={(next) => {
              setTvSound(next);
              setWebSound(next);
            }}
          />
        )}
        {address && (
          <Focusable
            className="setting"
            focusKey="SET-server-address"
            onEnter={() => {
              if (inWebOsShell()) return webOsChangeServer();
              forgetServer();
              location.reload();
            }}
            testId="change-server"
          >
            <span>Server address</span>
            <span className="setting-val">{address}</span>
          </Focusable>
        )}
      </FocusSection>
    </section>
  );
}

/** Watch party across homes: a TV shows a code to join with; a phone or computer sends a party to a TV (pages/PartyTv.tsx) */
function WatchPartySection() {
  const nav = useNavigate();
  const tv = isTvClient() || inNativeShell();
  return (
    <section className="settings-section" id="watch-party" data-testid="settings-watch-party">
      <FocusSection focusKey="SETTINGS-watch-party" className="settings-list">
        <Focusable focusKey="SET-party" className="setting" testId={tv ? 'setting-party-tv' : 'setting-party-send'} onEnter={() => nav(tv ? '/together/tv' : '/together/pair')}>
          <span className="setting-label">
            {tv ? 'Join a party on this TV' : 'Watch on TV'}
            <small>{tv ? 'Shows a code; send the party from your phone' : 'Send a party to a TV that shows a code'}</small>
          </span>
          <span className="setting-val">
            <Icon name="chevronRight" size={16} />
          </span>
        </Focusable>
        {!tv && (
          <Focusable className="setting" testId="setting-party-join" onEnter={() => nav('/together/join')}>
            <span className="setting-label">
              Join with a link
              <small>Paste a party link from a friend with their own server</small>
            </span>
            <span className="setting-val">
              <Icon name="chevronRight" size={16} />
            </span>
          </Focusable>
        )}
      </FocusSection>
    </section>
  );
}

/** the open weather backdrops' renderer, tier and frame rate (set by components/weather/WeatherBackdrop while one is on screen) */
function weatherDiag(): string {
  const f = (window as unknown as { __evsiuWeather?: () => { renderer: string; tier: string; fps: number; size: string; degraded: boolean }[] }).__evsiuWeather;
  const d = f?.() ?? [];
  return d.length ? d.map((x) => `${x.renderer} ${x.tier} ${x.size} ${Math.round(x.fps)} fps${x.degraded ? ' (degraded)' : ''}`).join('; ') : 'none open';
}

/** Fast mode (this device; app/fast.ts): the lightest the app can be. The rows it decides say so meanwhile and keep what they were set to */
function FastSetting() {
  const fast = useFast();
  return (
    <PickRow
      id="fast"
      label="Fast mode"
      says
      hint="No motion, glass or previews here"
      options={[{ v: false, label: 'Off' }, { v: true, label: 'On' }]}
      value={fast}
      onPick={(next) => {
        setFast(next);
        refreshGlass(); // (the motion follows the glass, app/fx.ts)
      }}
      valueProps={{ 'data-fast': String(fast) }}
    />
  );
}
/** rows Fast mode decides while it is on */
const FAST_OWNS = new Set<string>(['glass', 'seasonalDecor', 'autoplayPreviews']);
const FAST_HINT = 'Off while Fast mode is on';

/** Effects: how much motion the app uses (this device; app/fx.ts). Shows what Automatic resolved to. */
function EffectsSetting() {
  const fast = useFast();
  const [pref, setPref] = useState<FxPref>(loadFxPref);
  return (
    <PickRow
      id="fx"
      label="Motion"
      says={fast}
      hint={fast ? FAST_HINT : 'This device only'}
      options={FX_PREFS.map((v) => ({ v, label: FX_LABEL[v] }))}
      value={pref}
      onPick={(next) => {
        setFxPref(next);
        setPref(next);
      }}
      valueProps={{ 'data-fx-pref': pref, 'data-fx-tier': currentFx() }}
    />
  );
}

/** Hold speed: how long OK is held on a tile before its options open (saved with the profile, so every device follows it) */
function HoldSpeedSetting() {
  const { settings, setSettings } = useApp();
  const ms = normalizeHoldMs(settings.holdMs);
  const word = (v: number) => (v === 350 ? 'Quick' : v === 600 ? 'Slow' : 'Normal');
  return (
    <PickRow
      id="hold"
      label="Hold speed"
      hint="Hold OK on a tile for its options"
      options={HOLD_SPEEDS.map((v) => ({ v: v as number, label: word(v) }))}
      value={ms}
      onPick={(next) => {
        setHoldMs(next); // this device at once; the profile's copy goes to the server with the other settings
        setSettings({ ...settings, holdMs: next });
      }}
      valueProps={{ 'data-hold-ms': ms }}
    />
  );
}

/** the updates' own trouble is on the Software update row, everything else on Setup's */
const isUpdate = (a: { id?: string }) => a.id === 'updates';

/** Settings › Setup row: says which service needs attention (a missing key, a paused indexer) */
function SetupRow({ source, onOpen }: { source: CinemaSource; onOpen: () => void }) {
  const h = useSetupHealth(source).health;
  const need = h ? [...(h.problem ? ['Server settings'] : []), ...h.attention.filter((a) => !isUpdate(a)).map((a) => a.label)] : [];
  return (
    <Focusable className={`setting${need.length ? ' setting-says' : ''}`} focusKey="SET-setup" onEnter={onOpen} testId="open-setup">
      <span className="setting-label">
        Setup
        <small data-testid="setup-attention">{setupLine(need)}</small>
      </span>
      {need.length > 0 && <span className="setup-attn-dot" aria-hidden />}
      <Icon name="chevronRight" size={16} />
    </Focusable>
  );
}

/** Settings › Software update row: the version that runs and what is true about it, in words */
function SoftwareUpdateRow({ health: h, focusKey, testId }: { health: SetupHealth | null; focusKey: string; testId: string }) {
  const nav = useNavigate();
  return (
    <Focusable className="setting setting-says" focusKey={focusKey} to="/settings/update" onEnter={() => nav('/settings/update')} testId={testId}>
      <span className="setting-label">
        Software update
        <small>{h ? softwareLine({ update: h.update, current: h.current, deploys: h.managed === 'deploys', updating: h.updating, failed: h.attention.some(isUpdate) }) : ''}</small>
      </span>
      <Icon name="chevronRight" size={16} />
    </Focusable>
  );
}

/** "Resume: Low Tide S1E3 · this app sent 21:04 (progress) 12 s ago · server 21:04 from report, 12 s ago · queued 0": what the app thinks, so a wrong resume point can be told from a wrong server one */
function ResumeDiag({ source }: { source: CinemaSource }) {
  const [line, setLine] = useState('looking…');
  useEffect(() => {
    let live = true;
    const kv = typeof localStorage !== 'undefined' ? localStorage : undefined;
    const who = source.currentProfile()?.id || undefined;
    const mine = lastReport(kv, who);
    const queued = kv ? pending(kv, Date.now(), who).length : 0;
    if (!mine) { setLine(`nothing played on this device yet · queued ${queued}`); return; }
    const now = Date.now();
    const me = `this app sent ${formatClock(mine.positionSec)} (${mine.event}) ${describeAge(now - mine.at)}`;
    setLine(`${me} · asking the server…`);
    void (source.savedPosition?.(mine.itemId) ?? Promise.resolve(undefined)).then((p) => {
      if (!live) return;
      const srv = p?.ledger ? `server holds ${p.ledger.played && !p.ledger.positionSec ? 'watched' : formatClock(p.ledger.positionSec)} (${p.ledger.source}, ${describeAge(p.serverNow - p.ledger.updatedAt)})` : source.savedPosition ? 'server holds nothing for it' : 'no server';
      const jf = p?.jellyfin && p.jellyfin.positionSec > 0 ? ` · Jellyfin ${formatClock(p.jellyfin.positionSec)}` : '';
      setLine(`${p?.title ?? mine.title ?? 'last title'}: ${me} · ${srv}${jf} · queued ${queued}`);
    });
    return () => { live = false; };
  }, [source]);
  return <p data-testid="resume-diag">Resume: {line}</p>;
}

/** a choice whose line says what that choice does (the row shows the current one's, the list each one's) */
const SUB_HINT: Record<string, string> = { needed: 'In your language, when the audio isn’t', always: 'On every title that has them' };
const optHint = (key: string, v: unknown): string | undefined => (key === 'quality' ? qualityHint(String(v)) : key === 'subtitleMode' ? SUB_HINT[String(v)] : undefined);

/** one titled group of setting rows (heading off when the group is the whole page under its own title) */
function SettingGroup({ g, heading = true }: { g: { title: string; items: typeof SETTING_OPTS }; heading?: boolean }) {
  const { settings, setSettings } = useApp();
  const fast = useFast();
  return (
    <section className="settings-section" id={groupId(g.title)}>
      {heading && <h2 className="row-title">{g.title}</h2>}
      <FocusSection focusKey={`SETTINGS-${g.title}`} className="settings-list">
        {g.items.map((s) => {
          // (an older profile may hold 2 or 3 "ads before playback": that is one ad now, shown as On)
          const stored = s.key === 'adsPre' ? Math.min(1, Math.max(0, Number(settings.adsPre) || 0)) : s.key === 'adsPerBreak' ? adsPerBreak(settings) : s.key === 'liveSaveQuality' ? (settings.liveSaveQuality ?? 'best') : s.key === 'subtitleMode' ? subtitleMode(settings) : settings[s.key];
          const cur = s.opts.find((o) => o.v === stored) ?? s.opts[0]!;
          // Automatic glass that chose lite because the browser draws without a graphics card says so (and how to get the clear look back)
          const softGlass = s.key === 'glass' && cur.v === 'auto' && document.documentElement.dataset.glassWhy === 'software';
          const hint = fast && FAST_OWNS.has(s.key) ? FAST_HINT : softGlass ? 'Lite: turn on hardware acceleration in this browser for clear glass' : optHint(s.key, cur.v) ?? (TV_OWN.has(s.key) && isTvLayout() ? 'On this TV only' : HINTS[s.key]);
          return (
            <Fragment key={s.key}>
              {s.key === 'theme' && <FastSetting />}
              <PickRow
                id={s.key}
                label={s.label}
                hint={hint}
                says={fast && FAST_OWNS.has(s.key)}
                options={s.opts.map((o) => ({ ...o, hint: optHint(s.key, o.v) }))}
                value={cur.v}
                onPick={(v) => {
                  // (turning the original-language rule on or off must not change the Subtitles row under it)
                  setSettings({ ...settings, ...(s.key === 'originalLanguage' ? { subtitleMode: subtitleMode(settings) } : {}), [s.key]: v });
                  if (s.key === 'glass') applyGlassMode(v as Settings['glass']);
                }}
              />
              {s.key === 'glass' && <EffectsSetting />}
            </Fragment>
          );
        })}
      </FocusSection>
    </section>
  );
}

type IconName = Parameters<typeof Icon>[0]['name'];
/** one category of Settings: a row in the list (phones) or the side list (wide screens), and the page it opens */
type Category = { id: string; title: string; icon: IconName; band: number; body: ReactNode; dot?: boolean; /** a word where a dot would leave it a guess */ word?: string };

/** the side list + pane from this width up (TVs always); narrower screens get the list, then one page per category */
const SPLIT_MIN = 900;
function useSplit(): boolean {
  const tvLayout = typeof document !== 'undefined' && document.documentElement.classList.contains('layout-tv');
  const q = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(`(min-width: ${SPLIT_MIN}px)`) : null;
  const [wide, setWide] = useState(() => tvLayout || !!q?.matches);
  useEffect(() => {
    if (!q || tvLayout) return;
    const on = () => setWide(q.matches);
    q.addEventListener?.('change', on);
    return () => q.removeEventListener?.('change', on);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return wide;
}

/** old in-page anchors (#notifications from the bell, #tmdb from a service page) open the category that holds them */
const ANCHOR_TO_CATEGORY: Record<string, string> = { notifications: 'notifications', tmdb: 'demo', stats: 'stats', 'cant-get': 'stats', install: 'install' };

export default function SettingsPage() {
  const { settings, profile, source, setProfile } = useApp();
  const nav = useNavigate();
  const loc = useLocation();
  const { section } = useParams<{ section?: string }>();
  const notes = source.notifications();
  const caps = source.caps();
  useEffect(() => () => source.markNotificationsRead(), [source]);
  const groups = groupedOpts(source.mode === 'mock', !!profile?.isKids, settings);
  const admin = !!profile?.isAdmin;
  // Settings > Ads > Your ads (the server's ads folder): one api object for the page's life
  const [adLib, setAdLib] = useState<import('../../../shared/types').AdLibraryApi | null>(null);
  useEffect(() => {
    if (!settings.ads || !admin || adLib) return;
    const get = source.adLibrary ? source.adLibrary() : source.mode === 'live' ? import('../data/live/adLibraryApi').then((m) => m.adLibraryFor(source)) : Promise.resolve(null);
    void get.then((a) => a && setAdLib(a)).catch(() => undefined);
  }, [settings.ads, admin, source]); // eslint-disable-line react-hooks/exhaustive-deps
  const update = useAppUpdate();
  const tv = !!nativeSound() || !!update || tvWebSoundAvailable() || import.meta.env.VITE_SERVER_SETUP === '1' || inWebOsShell();
  const health = useSetupHealth(source, admin).health;
  const softwareWord = health?.updating ? 'Updating' : health?.update ? 'Update' : undefined;
  const softwareNews = !!softwareWord || !!health?.attention.some(isUpdate);
  const split = useSplit() && !new URLSearchParams(loc.search).has('setlist');

  const group = (title: string, heading = true) => {
    const g = groups.find((x) => x.title === title);
    return g ? <SettingGroup key={title} g={g} heading={heading} /> : null;
  };
  const cats: Category[] = [];
  if (profile) {
    cats.push({
      id: 'profile',
      title: profile.name,
      icon: 'people',
      band: 0,
      body: (
        <section className="settings-section settings-profile-section" id="profile">
          <FocusSection focusKey="SET-PROFILE" className="settings-profile" row>
            <ProfileAvatar p={profile} className="settings-avatar" />
            <span className="settings-profile-text">
              <span className="settings-profile-name" data-testid="settings-profile-name">{profile.name}</span>
              {profile.isKids && <span className="small muted">Kids · up to {profile.maxCert}</span>}
            </span>
            <Focusable focusKey="SET-picture" className="btn btn-pill" onEnter={() => nav('/settings/picture')} testId="change-picture">
              Change picture
            </Focusable>
            <Focusable
              className="btn btn-pill"
              onEnter={() => {
                source.logout();
                setProfile(null);
                nav('/profiles');
              }}
              testId="switch-profile"
              label="Switch profile"
            >
              Switch profile
            </Focusable>
            {admin && (
              <Focusable className="btn btn-pill" onEnter={() => nav('/profiles/manage')} testId="settings-manage-profiles">
                Manage profiles
              </Focusable>
            )}
          </FocusSection>
        </section>
      ),
    });
  }
  if (notes.length > 0) {
    cats.push({
      id: 'notifications',
      title: 'Notifications',
      icon: 'bell',
      band: 0,
      dot: notes.some((n) => !n.read),
      body: (
        <section className="settings-section" id="notifications">
          <FocusSection focusKey="SET-NOTES" className="settings-list set-notes">
            {notes.map((n) => (
              <Focusable key={n.id} className={`setting${n.read ? '' : ' unread'}`} focusKey={`SET-note-${n.id}`} testId={`note-${n.id}`} onEnter={() => nav(notificationPath(n))}>
                <span className="setting-label">{n.message}</span>
                <span className="setting-val">{new Date(n.at).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span>
              </Focusable>
            ))}
          </FocusSection>
        </section>
      ),
    });
  }
  cats.push({ id: 'playback', title: 'Playback', icon: 'play', band: 1, body: <>{group('Playback', false)}{group('Previews')}</> });
  cats.push({ id: 'language', title: 'Language & subtitles', icon: 'subtitles', band: 1, body: group('Language & subtitles', false) });
  cats.push({ id: 'appearance', title: 'Appearance', icon: 'sparkle', band: 1, body: group('Appearance', false) });
  if (groups.some((g) => g.title === 'Sports')) cats.push({ id: 'sports', title: 'Sports', icon: 'trophy', band: 1, body: group('Sports', false) });
  if (groups.some((g) => g.title === 'Ads')) {
    cats.push({ id: 'ads', title: 'Ads', icon: 'trailer', band: 1, body: <>{group('Ads', false)}{settings.ads && admin && adLib && <AdLibrary api={adLib} />}</> });
  }
  if (groups.some((g) => g.title === 'Downloads')) cats.push({ id: 'downloads', title: 'Downloads', icon: 'download', band: 1, body: group('Downloads', false) });
  cats.push({
    id: 'remote',
    title: 'Remote',
    icon: 'remote',
    band: 2,
    body: (
      <>
        <section className="settings-section" id="group-more">
          <FocusSection focusKey="SETTINGS-more" className="settings-list">
            <HoldSpeedSetting />
            <Focusable className="setting" onEnter={() => nav('/remote')} testId="open-remote">
              <span className="setting-label">
                Use as a remote
                <small>Control what plays on another screen</small>
              </span>
              <span className="setting-val"><Icon name="chevronRight" size={16} /></span>
            </Focusable>
          </FocusSection>
        </section>
        <VoiceSettings />
      </>
    ),
  });
  if (tv) cats.push({ id: 'this-tv', title: 'This TV', icon: 'shows', band: 2, body: <ThisTvSection update={update} heading={false} /> });
  cats.push({
    id: 'together',
    title: 'Watch party',
    icon: 'people',
    band: 2,
    body: <WatchPartySection />,
  });
  cats.push({
    id: 'family',
    title: admin ? 'Family & privacy' : 'Watch history',
    icon: 'lock',
    band: 2,
    body: (
      <Suspense fallback={null}>
        <SharingSection />
        <HistorySection />
        <SecuritySection />
      </Suspense>
    ),
  });
  cats.push({ id: 'install', title: 'Install the app', icon: 'download', band: 2, body: <InstallSection /> });
  // the library in numbers: everyone's (each part hides itself when the server doesn't share it)
  cats.push({ id: 'stats', title: 'Stats', icon: 'speed', band: 3, body: <><StatsSection source={source} /><CantGetSection source={source} /></> });
  if (admin) {
    cats.push({
      id: 'server',
      title: 'Server',
      icon: 'settings',
      band: 3,
      // a service that needs attention is the red dot its row explains; a new version is a word
      dot: !!health && (!!health.problem || health.attention.some((a) => !softwareWord || !isUpdate(a))),
      word: softwareWord,
      body: (
        <section className="settings-section" id="admin-tools">
          <FocusSection focusKey="SETTINGS-setup" className="settings-list">
            <SoftwareUpdateRow health={health} focusKey="SET-software" testId="open-software-update" />
            <SetupRow source={source} onOpen={() => nav('/settings/setup')} />
          </FocusSection>
          <Suspense fallback={null}><StorageSection /></Suspense>
          {source.getTiles && (
            <Disclosure id="tile-changes" label="Tile changes">
              <TilesSection source={source} />
            </Disclosure>
          )}
          <Disclosure id="server-tools" label="Health, catalog and ad-break tools">
            <StackHealth source={source} />
            <CoverageAbout source={source} />
            <Suspense fallback={null}>
              <BreakAudit />
            </Suspense>
          </Disclosure>
        </section>
      ),
    });
  }
  if (source.mode === 'mock') cats.push({ id: 'demo', title: 'Demo', icon: 'sparkle', band: 3, body: <>{group('Demo', false)}<ConnectTmdb /></> });
  cats.push({
    id: 'about',
    title: 'About',
    icon: 'info',
    band: 3,
    body: (
      <section className="settings-section about-credits" id="about" data-testid="licenses">
        <BuildAbout />
        <Disclosure id="details" label="Device details">
          <div className="mono muted settings-diag">
            <p>
              Source: {source.mode === 'mock' ? 'MockSource (simulated, in-browser)' : 'Live (Jellyfin + Seerr via BFF)'} · Profile: {profile?.name}
              {profile?.maxCert ? ` · up to ${profile.maxCert}` : ''}
            </p>
            <p>
              Device: {caps.cls} · {caps.hdr.dv ? 'Dolby Vision' : caps.hdr.hdr10 ? 'HDR10' : 'SDR'}
              {caps.hdr.hdr10plus ? ' · HDR10+' : ''} · audio {caps.passthrough ? 'passthrough' : 'decoded'}
              {caps.networkCapMbps ? ` · Ethernet cap ${caps.networkCapMbps} Mbps` : ''} · glass {document.documentElement.dataset.glass ?? 'full'} · effects {document.documentElement.dataset.fx ?? 'full'}{fastMode() ? ' · Fast mode' : ''}
            </p>
            <p data-testid="nav-diag">Navigation: {perfLine()} <Focusable className="chip" onEnter={perfReset} testId="nav-diag-reset" label="Reset the navigation measurement">reset</Focusable></p>
            <ResumeDiag source={source} />
            <p data-testid="weather-diag">Weather backdrop: {weatherDiag()}</p>
            <p data-testid="swarm-diag">Loader (Preparing screen): {swarmBudgetLine()}</p>
            <p data-testid="perf-diag">Launch speed (last page opened at launch): {launchPerfLine()}</p>
            <p>Build {__BUILD_TIME__}</p>
          </div>
        </Disclosure>
        {(source.testModeArm || nativeDebugProbe() !== null) && (
          <FocusSection focusKey="SETTINGS-tests" className="settings-list">
            {source.testModeArm && <TestModeRow />}
            {nativeDebugProbe() !== null && <DebugProbeRow />}
          </FocusSection>
        )}
        <p className="small muted" data-testid="avatar-credits">
          Pictures and details from{' '}
          <a href="https://www.themoviedb.org" target="_blank" rel="noreferrer">
            TMDB
          </a>
          ; this product uses the TMDB API but is not endorsed or certified by TMDB.
        </p>
        <p className="small muted" data-testid="weather-credits">
          Weather by{' '}
          <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">
            Open-Meteo.com
          </a>{' '}
          (CC BY 4.0); shader shapes after Inigo Quilez (
          <a href="https://iquilezles.org/" target="_blank" rel="noreferrer">
            iquilezles.org
          </a>
          ).
        </p>
      </section>
    ),
  });

  // an old anchor link (#notifications, #tmdb) opens its category
  const rewrite = useRewriteAddress();
  useEffect(() => {
    const id = ANCHOR_TO_CATEGORY[loc.hash.replace(/^#/, '')];
    if (id && cats.some((c) => c.id === id)) rewrite(`/settings/${id}${loc.search}`);
  }, [loc.hash]); // eslint-disable-line react-hooks/exhaustive-deps

  const known = cats.find((c) => c.id === section);
  // wide screens always show a pane (the first category when none is named); phones show the list until one is picked
  const open = known ?? (split ? cats[0] : undefined);
  // (the list on a phone starts with nothing lit: a touch screen has no focus to show)
  // Right on another category opens it and goes in: on a slow TV the page's own focus came last and pulled it back to the list
  useInitialFocus(split ? `SET-nav-${open?.id ?? ''}` : null, [split, open?.id], (cur) => !!document.querySelector(`[data-testid="settings-pane-${open?.id}"] [data-fk="${CSS.escape(cur)}"]`));
  const go = (id: string) => nav(`/settings/${id}${loc.search}`, { replace: split });
  // D-pad between the side list and the pane (tvOS): both are `data-nav-lane` (nav/spatial.tsx), so Up / Down stay in their column
  // and Left past the pane's edge goes back to the open category.
  // Right from any row of the list opens that category and enters it at its first control (its rows may still be loading: wait for them)
  const enterPane = (id: string): boolean => {
    if (id !== open?.id) go(id);
    let tries = 0;
    const attempt = () => {
      if (getCurrentFocusKey() !== `SET-nav-${id}`) return; // moved on meanwhile
      const k = document.querySelector(`[data-testid="settings-pane-${id}"] [data-fk]:not([data-nofocus])`)?.getAttribute('data-fk');
      if (k && doesFocusableExist(k)) setFocus(k);
      else if (tries++ < 40) setTimeout(attempt, 50);
    };
    attempt();
    return false;
  };
  const at = (k: string | null) => (k ? document.querySelector(`[data-fk="${k.replace(/["\\]/g, '\\$&')}"]`) : null);
  useEffect(() => {
    if (!split || !open) return;
    const onKey = (e: KeyboardEvent) => {
      const dir = dirOfKey(e);
      const cur = getCurrentFocusKey();
      const el = at(cur);
      const pane = el?.closest('.set-pane');
      if ((dir !== 'up' && dir !== 'down') || !cur || !el || !pane) return;
      const to = at(nextFocusKey(cur, dir));
      const mine = to?.closest('.set-pane') ? to : null;
      // text with no control in it (the activity log, a long list, the health report): Up / Down scroll through it before moving on
      const vh = window.innerHeight;
      const here = el.getBoundingClientRect();
      const by =
        dir === 'down'
          ? mine
            ? mine.getBoundingClientRect().top > vh * 1.6 ? vh * 0.6 : 0
            : Math.min(vh * 0.6, pane.getBoundingClientRect().bottom - vh * 0.92)
          : here.bottom < vh * 0.1
            ? -Math.min(vh * 0.6, vh * 0.3 - here.top)
            : mine && mine.getBoundingClientRect().bottom < -vh * 0.6 ? -vh * 0.6 : 0;
      if (Math.abs(by) < 8 || (dir === 'down' && by < 0)) return;
      e.preventDefault();
      e.stopPropagation();
      glideTo(window, 'y', Math.max(0, window.scrollY + by));
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [split, open?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // a TV: Back goes one step, from the page to the list of sections; the next one leaves Settings
  useBackHandler(() => {
    if (!open || !at(getCurrentFocusKey())?.closest('.set-pane')) return false;
    setFocus(`SET-nav-${open.id}`);
  }, split && isTvLayout());

  // on Settings' first screen, not three pages down: a newer version of the server (admin), or of this TV's app
  const updateBanner = (update?.ready || (softwareNews && open?.id !== 'server')) && (
    <section className="settings-section settings-update-ready" data-testid="update-ready">
      <FocusSection focusKey="SETTINGS-update-ready" className="settings-list">
        {softwareNews && open?.id !== 'server' && <SoftwareUpdateRow health={health} focusKey="SET-software-top" testId="software-update-top" />}
        {update?.ready && <UpdateRow st={update} focusKey="SET-update-top" testId="setting-update-top" />}
      </FocusSection>
    </section>
  );
  const navItem = (c: Category, asRow: boolean) => (
    <Focusable
      key={c.id}
      focusKey={`SET-nav-${c.id}`}
      className={asRow ? 'setting set-cat-row' : `set-nav-item${open?.id === c.id ? ' is-selected' : ''}`}
      selected={!asRow && open?.id === c.id}
      onEnter={() => go(c.id)}
      onArrow={asRow ? undefined : (dir) => (dir === 'right' ? enterPane(c.id) : true)}
      testId={`settings-nav-${c.id}`}
      label={c.title}
    >
      <span className="set-cat-icon" aria-hidden>
        {c.id === 'profile' && profile ? <ProfileAvatar p={profile} className="set-nav-avatar" /> : <Icon name={c.icon} size={asRow ? 20 : 18} />}
      </span>
      <span className="set-cat-title">{c.title}</span>
      {c.word && <span className="set-word" data-testid={`settings-word-${c.id}`}>{c.word}</span>}
      {c.dot && <span className="setup-attn-dot" aria-hidden />}
      {asRow && <Icon name="chevronRight" size={16} />}
    </Focusable>
  );
  const bands = [...new Set(cats.map((c) => c.band))];

  if (split && open) {
    return (
      <div className="page settings-page settings-calm settings-split" data-testid="settings-page" data-layout="split">
        <h1 className="page-title">Settings</h1>
        {updateBanner}
        <div className="set-split">
          <div className="set-nav" data-nav-lane="" data-scroll="">
            <FocusSection focusKey="SET-NAV" className="set-nav-in" testId="settings-nav" preferredChild={`SET-nav-${open.id}`}>
              {bands.map((b) => (
                <div key={b} className="set-nav-band">
                  {cats.filter((c) => c.band === b).map((c) => navItem(c, false))}
                </div>
              ))}
            </FocusSection>
          </div>
          <div className="set-pane" data-nav-lane={`SET-nav-${open.id}`} key={open.id} data-testid={`settings-pane-${open.id}`}>
            {open.id !== 'profile' && <h2 className="set-pane-title">{open.title}</h2>}
            {open.body}
          </div>
        </div>
      </div>
    );
  }
  if (open) {
    return (
      <div className="page settings-page settings-calm settings-sub" data-testid="settings-page" data-layout="page">
        <h1 className="page-title">{open.id === 'profile' ? 'Profile' : open.title}</h1>
        <div className="set-pane" data-testid={`settings-pane-${open.id}`}>{open.body}</div>
      </div>
    );
  }
  return (
    <div className="page settings-page settings-calm settings-home" data-testid="settings-page" data-layout="list">
      <h1 className="page-title">Settings</h1>
      {updateBanner}
      {/* the person's own card leads the list (picture, Switch profile), then the categories in their bands */}
      {cats.find((c) => c.id === 'profile')?.body}
      {bands.map((b) => {
        const rows = cats.filter((c) => c.band === b && c.id !== 'profile');
        return rows.length ? (
          <FocusSection key={b} focusKey={`SET-CATS-${b}`} className="settings-list set-cats">
            {rows.map((c) => navItem(c, true))}
          </FocusSection>
        ) : null;
      })}
    </div>
  );
}


/**
 * Settings → Connect TMDB (demo only): paste a TMDB API key (v3) or read-access token (v4). The demo then calls TMDB
 * directly from this browser and every row, title page, person and search becomes real. The key is stored only in
 * this browser's localStorage; it is never part of the built file.
 */
function ConnectTmdb() {
  const { source, bump, toast } = useApp();
  const mock = source as unknown as MockSource;
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [connected, setConnected] = useState(!!mock.tmdbConnected);
  return (
    <section className="settings-section tmdb-connect" id="tmdb" data-testid="tmdb-connect">
      <h2 className="row-title">Connect TMDB (optional)</h2>
      <p className="muted settings-intro">
        Add a free TMDB key for real posters and what’s popular now. It stays in this browser.
      </p>
      {connected ? (
        <FocusSection focusKey="TMDB" className="tmdb-row" row>
          <span className="avail avail-ready">
            <span className="avail-mark" />
            <span className="avail-word">Connected — rows come from TMDB</span>
          </span>
          <Focusable
            className="btn btn-pill"
            testId="tmdb-disconnect"
            onEnter={() => {
              mock.disconnectTmdb();
              setConnected(false);
              bump();
              toast('Disconnected from TMDB', 'info');
            }}
          >
            Disconnect
          </Focusable>
        </FocusSection>
      ) : (
        <FocusSection focusKey="TMDB" className="tmdb-row" row>
          <FieldRow focusKey="SET-tmdb-key" className="tmdb-key-row"><input className="tmdb-key mono" value={key} onChange={(e) => setKey(e.target.value)} placeholder="TMDB API key (v3) or read access token (v4)" aria-label="TMDB API key or read access token" data-testid="tmdb-key" autoComplete="off" spellCheck={false} /></FieldRow>
          <Focusable
            className="btn btn-pill"
            testId="tmdb-connect-btn"
            disabled={busy || !key.trim()}
            onEnter={async () => {
              setBusy(true);
              setErr('');
              try {
                await mock.connectTmdb(key);
                setConnected(true);
                setKey('');
                bump();
                toast('Connected to TMDB', 'ok');
              } catch (e) {
                setErr((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? 'Checking…' : 'Connect'}
          </Focusable>
        </FocusSection>
      )}
      {err && (
        <p className="warn" role="alert" data-testid="tmdb-error">
          {err}
        </p>
      )}
      <p className="small muted attribution-inline">
        {ATTRIBUTION.tmdb}. {ATTRIBUTION.justwatch}.
      </p>
    </section>
  );
}

const fmtBuildTime = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};
/** Settings > About (admin only): what the library holds vs what search and the rails can reach, so a missing title can be told apart from a capped rail */
function CoverageAbout({ source }: { source: CinemaSource }) {
  const [c, setC] = useState<CatalogCoverage | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const load = () => {
    setBusy(true);
    source.getCoverage().then(setC, () => setC(null)).finally(() => setBusy(false));
  };
  const n = (x: number) => x.toLocaleString('en-US');
  return (
    <div className="build-about coverage-about" data-testid="catalog-coverage">
      <h3 className="row-title">Catalog coverage</h3>
      {c === undefined && (
        <Focusable className="btn btn-pill" focusKey="ABOUT-coverage" onEnter={load} testId="coverage-load">{busy ? 'Reading…' : 'Check catalog coverage'}</Focusable>
      )}
      {c === null && <p className="muted" data-testid="coverage-error">Couldn’t read the coverage just now.</p>}
      {c && (
        <>
          <dl className="build-grid">
            <dt>Jellyfin reports</dt>
            <dd data-testid="coverage-jellyfin">{n(c.library.jellyfinReports.movies)} movies · {n(c.library.jellyfinReports.series)} shows</dd>
            <dt>Searchable</dt>
            <dd data-testid="coverage-searchable">{n(c.library.searchable.movies)} movies · {n(c.library.searchable.series)} shows</dd>
            {c.library.dropped.map((d) => (
              <Fragment key={d.reason}>
                <dt>Left out: {d.reason}</dt>
                <dd>{n(d.count)}{d.examples.length ? ` · ${d.examples.slice(0, 3).join(', ')}` : ''}</dd>
              </Fragment>
            ))}
            <dt>With overview / tags</dt>
            <dd>{n(c.library.fieldCoverage.overview)} / {n(c.library.fieldCoverage.tags)}</dd>
            <dt>Themes</dt>
            <dd>{c.themes.total} · in season: {c.themes.inSeason.join(', ') || 'none'}</dd>
          </dl>
          {c.rails.length > 0 && (
            <ul className="coverage-rails" data-testid="coverage-rails">
              {c.rails.map((r) => (
                <li key={`${r.page}:${r.id}`} className={r.capped ? 'bad' : 'ok'}>
                  <b>{r.page} · {r.title}</b> <span>{r.returned} of {r.eligible}{r.capped ? ' (capped, no See all)' : r.seeAll ? ' (See all)' : ''}</span>
                </li>
              ))}
            </ul>
          )}
          {c.notes.map((t) => <p key={t} className="small muted">{t}</p>)}
        </>
      )}
    </div>
  );
}

/** Settings > About: exactly which build this device runs (commit, version, time) and which one the server has */
function BuildAbout() {
  const [server, setServer] = useState<BuildReport | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void fetchServerBuild().then((b) => live && setServer(b));
    return () => { live = false; };
  }, []);
  const stale = buildDiffers(loadedBuild, server?.web);
  return (
    <div className="build-about" data-testid="build-about">
      <h3 className="row-title">Build</h3>
      <dl className="build-grid">
        <dt>This device</dt>
        <dd data-testid="build-loaded"><b className="mono">{loadedBuild.sha}</b> · v{loadedBuild.version} · built {loadedBuild.time ? fmtBuildTime(loadedBuild.time) : 'time unknown'}</dd>
        <dt>Server</dt>
        <dd data-testid="build-server">
          {server === undefined ? 'Checking…' : server ? <><b className="mono">{server.server.sha}</b> · v{server.server.version} · built {server.server.time ? fmtBuildTime(server.server.time) : 'time unknown'}</> : 'Not reachable from here'}
        </dd>
        {server?.web && (
          <>
            <dt>Web build served</dt>
            <dd data-testid="build-served"><b className="mono">{server.web.sha}</b> · built {fmtBuildTime(server.web.time)}</dd>
          </>
        )}
      </dl>
      {server?.web && (
        <p className={`build-state ${stale ? 'warn' : 'ok'}`} data-testid="build-state">
          {stale ? 'The server has a newer build than this page. Reload to get it.' : 'This device runs the build the server is serving.'}
        </p>
      )}
    </div>
  );
}

type AuditView = { running?: boolean; progress?: { phase: string; done: number; total: number; elapsedMs: number } | null; at: string; summary: string; thinCollections: string[]; thinSeasonal?: string[]; seeAllIssues?: string[]; searchIssues?: string[]; pages: { page: string; rows: number; thinRows: string[]; problems: string[]; error?: string }[] };
type Health = { ok: boolean; services: Array<{ name: string; ok: boolean; warn?: boolean; ms: number; detail: string }> };
/** Admin only: every service the app depends on (Jellyfin, Seerr, Radarr/Sonarr, the media mount, cache disk) with timings */
function StackHealth({ source }: { source: unknown }) {
  const live = source as { catalogAudit?: (run?: boolean) => Promise<AuditView>; stackHealth?: () => Promise<Health>; pipelineStats?: () => Promise<{ count: number; medianSec: number | null; p90Sec: number | null; slowestSec: number | null }> };
  const [pl, setPl] = useState<{ count: number; medianSec: number | null; p90Sec: number | null; slowestSec: number | null } | null>(null);
  const [h, setH] = useState<Health | null>(null);
  const [err, setErr] = useState(false);
  const [au, setAu] = useState<AuditView | null>(null);
  const [auBusy, setAuBusy] = useState(false);
  // the audit runs on the server in the background: ask for it, then poll its progress until it has a finished report
  const audit = (fresh: boolean) => {
    setAuBusy(true);
    live.catalogAudit?.(fresh).then(setAu, () => setAuBusy(false));
  };
  useEffect(() => {
    if (!auBusy) return;
    const t = setInterval(() => {
      live.catalogAudit?.(false).then((r) => { setAu(r); if (!r.running) setAuBusy(false); }, () => undefined);
    }, 2000);
    return () => clearInterval(t);
  }, [auBusy]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (au?.running && !auBusy) setAuBusy(true); }, [au?.running]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = () => {
    setErr(false);
    live.stackHealth?.().then(setH, () => setErr(true));
    live.pipelineStats?.().then(setPl, () => undefined);
  };
  useEffect(run, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!live.stackHealth) return null;
  return (
    <div className="stack-health" data-testid="stack-health">
      <h3 className="row-title">
        System health {h && <span className={h.ok ? 'ok' : 'bad'}>{h.ok ? 'All up' : 'Needs attention'}</span>}
      </h3>
      {err && <p className="muted">Couldn’t read the stack just now.</p>}
      <ul>
        {(h?.services ?? []).map((x) => (
          <li key={x.name} className={x.ok ? (x.warn ? 'warn' : 'ok') : 'bad'}>
            <i aria-hidden="true" /> <b>{x.name}</b> <span>{x.detail}</span> <em>{x.ms} ms</em>
          </li>
        ))}
      </ul>
      {pl && pl.count > 0 && (
        <p className="muted" data-testid="pipeline-stats">
          Request → ready since the last restart: median {pl.medianSec} s · slowest {pl.slowestSec} s · {pl.count} title{pl.count === 1 ? '' : 's'}
        </p>
      )}
      <Focusable className="btn btn-pill" onEnter={run} testId="stack-health-refresh">
        Re-check
      </Focusable>
      {live.catalogAudit && (
        <div className="catalog-audit" data-testid="catalog-audit">
          <h3 className="row-title">Catalog audit</h3>
          {auBusy && au?.progress && <p className="muted" data-testid="catalog-audit-progress">Checking: {au.progress.phase} · {au.progress.done}/{au.progress.total} · {Math.round(au.progress.elapsedMs / 1000)} s</p>}
          {au?.at ? (
            <>
              <p className="muted">{au.summary} · {new Date(au.at).toLocaleString()}</p>
              <ul>
                {au.pages.filter((p) => p.error || p.problems.length || p.thinRows.length).map((p) => (
                  <li key={p.page} className="bad"><i aria-hidden="true" /> <b>{p.page}</b> <span>{p.error ?? [...p.thinRows.slice(0, 4).map((x) => `thin: ${x}`), ...p.problems.slice(0, 3)].join(' · ')}</span></li>
                ))}
                {(au.seeAllIssues?.length ?? 0) > 0 && <li className="bad"><i aria-hidden="true" /> <b>See all</b> <span>{au.seeAllIssues!.slice(0, 4).join('; ')}</span></li>}
                {(au.searchIssues?.length ?? 0) > 0 && <li className="bad"><i aria-hidden="true" /> <b>Search</b> <span>{au.searchIssues!.slice(0, 6).join('; ')}</span></li>}
                {(au.thinSeasonal?.length ?? 0) > 0 && <li className="bad"><i aria-hidden="true" /> <b>Seasonal tiles</b> <span>{au.thinSeasonal!.slice(0, 8).join(', ')}</span></li>}
                {au.thinCollections.length > 0 && <li className="bad"><i aria-hidden="true" /> <b>Collections</b> <span>{au.thinCollections.slice(0, 8).join(', ')}</span></li>}
              </ul>
            </>
          ) : <p className="muted">Not run yet.</p>}
          <Focusable className="btn btn-pill" onEnter={() => audit(true)} testId="catalog-audit-run">{auBusy ? 'Checking…' : au?.at ? 'Run again' : 'Run the audit'}</Focusable>
        </div>
      )}
    </div>
  );
}
