// Settings › Install the app: short numbered steps for every device a person could want evsiu Media on (Edison, 15 Dec 2026).
// One device at a time (picked from a chip row, starting on the device this page is open on), so the page stays short.
// The addresses come from this server (location.origin), never a hardcoded one: friends' own servers show their own.
import { useState, type ReactNode } from 'react';
import { Focusable, FocusSection } from '../nav/spatial';
import { inNativeShell } from '../native/bridge';
import { inWebOsShell } from '../native/webos';
import { savedServer } from '../app/ServerSetup';

export type InstallDevice = 'firetv' | 'googletv' | 'iphone' | 'android' | 'computer' | 'lg' | 'samsung' | 'appletv' | 'other';

export const INSTALL_DEVICES: { id: InstallDevice; label: string }[] = [
  { id: 'firetv', label: 'Fire TV' },
  { id: 'googletv', label: 'Google TV' },
  { id: 'iphone', label: 'iPhone & iPad' },
  { id: 'android', label: 'Android phone' },
  { id: 'computer', label: 'Computer' },
  { id: 'lg', label: 'LG TV' },
  { id: 'samsung', label: 'Samsung TV' },
  { id: 'appletv', label: 'Apple TV' },
  { id: 'other', label: 'Other TVs' },
];

/** the device this page is open on, so its steps show first */
export function guessInstallDevice(ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): InstallDevice {
  if (/AFT|Amazon|Silk/i.test(ua)) return 'firetv';
  if (inWebOsShell() || /Web0S|webOS/i.test(ua)) return 'lg';
  if (/Tizen/i.test(ua)) return 'samsung';
  if (inNativeShell() || /Android TV|GoogleTV|BRAVIA|SHIELD/i.test(ua)) return 'googletv';
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1)) return 'iphone';
  if (/Android/i.test(ua)) return 'android';
  return 'computer';
}

/** this server's address as people type it (the TV apps keep the one they were given) */
export function installAddress(): string {
  const saved = savedServer();
  if (saved && /^https?:\/\//.test(saved)) return saved.replace(/\/+$/, '');
  if (typeof location !== 'undefined' && /^https?:$/.test(location.protocol)) return location.origin;
  return 'your server address';
}

const B = ({ children }: { children: ReactNode }) => <b>{children}</b>;
const Addr = ({ children }: { children: ReactNode }) => <span className="mono install-addr">{children}</span>;

/** the steps for one device: 3 to 5 short lines, the menu path in bold, then at most one note */
export function installSteps(d: InstallDevice, addr: string): { steps: ReactNode[]; note?: ReactNode } {
  const https = addr.startsWith('https://');
  switch (d) {
    case 'firetv':
      return {
        steps: [
          <>Install <B>Downloader</B> from the Appstore.</>,
          <><B>Settings › My Fire TV › About</B>: select the device name 7 times to turn on Developer options.</>,
          <><B>Settings › My Fire TV › Developer options › Install unknown apps</B>: turn on Downloader.</>,
          <>At home, open Downloader, enter <Addr>{addr}/get/firetv</Addr> and choose <B>Install</B>.</>,
          <>Open <B>evsiu Media</B> and pick your profile. Updates arrive in the app.</>,
        ],
        note: <>The Fire TV Stick 4K Select can’t install apps from outside the Appstore.</>,
      };
    case 'googletv':
      return {
        steps: [
          <>Install <B>Downloader</B> from the Play Store.</>,
          <><B>Settings › System › About</B>: select Android TV OS build 7 times to turn on Developer options.</>,
          <><B>Settings › Apps › Security & restrictions › Unknown sources</B>: turn on Downloader.</>,
          <>At home, open Downloader, enter <Addr>{addr}/get/googletv</Addr> and choose <B>Install</B>.</>,
          <>Open <B>evsiu Media</B> and pick your profile.</>,
        ],
        note: <>Works on Chromecast with Google TV, Google TV Streamer, NVIDIA Shield and Sony, TCL and Hisense TVs.</>,
      };
    case 'iphone':
      return {
        steps: [
          <>Open <Addr>{addr}</Addr> in <B>Safari</B>.</>,
          <>Tap <B>Share</B>, then <B>Add to Home Screen</B>.</>,
          <>Open <B>evsiu Media</B> from your Home Screen and pick your profile.</>,
        ],
        note: https ? <>To watch on a TV, tap <B>AirPlay</B> in the player.</> : <>Add to Home Screen and downloads need your https address.</>,
      };
    case 'android':
      return {
        steps: [
          <>Open <Addr>{addr}</Addr> in <B>Chrome</B>.</>,
          <>Tap <B>⋮</B>, then <B>Install app</B>.</>,
          <>Open <B>evsiu Media</B> from your apps and pick your profile.</>,
        ],
        note: https ? <>To watch on a TV, tap <B>Cast</B> in the player.</> : <>Install app and downloads need your https address.</>,
      };
    case 'computer':
      return {
        steps: [
          <>Open <Addr>{addr}</Addr> in Chrome, Edge, Safari or Firefox.</>,
          <><B>Chrome or Edge</B>: click <B>Install</B> in the address bar. <B>Safari on a Mac</B>: <B>File › Add to Dock</B>.</>,
          <>Open <B>evsiu Media</B> like any other app and pick your profile.</>,
        ],
      };
    case 'lg':
      return {
        steps: [
          <>On the TV, install <B>Developer Mode</B> from the LG Content Store and sign in with a free LG developer account.</>,
          <>In Developer Mode, turn on <B>Dev Mode Status</B> (the TV restarts), then <B>Key Server</B>.</>,
          <>On a computer on the same network, install the evsiu Media <B>.ipk</B> with LG’s <B>ares-install</B> tool.</>,
          <>Open <B>evsiu Media</B> on the TV, enter <Addr>{addr}</Addr> and pick your profile.</>,
        ],
        note: <>Open Developer Mode about once a month and choose <B>Extend</B>, or the TV removes the app. A Fire TV or Google TV stick is easier.</>,
      };
    case 'samsung':
      return {
        steps: [
          <>On the TV, open <B>Apps</B> and press <B>1 2 3 4 5</B> on the remote.</>,
          <>Turn <B>Developer mode</B> on, enter your computer’s IP address and restart the TV.</>,
          <>On that computer, install the evsiu Media <B>.wgt</B> with Samsung’s Tizen tools.</>,
          <>Open <B>evsiu Media</B> on the TV and pick your profile.</>,
        ],
        note: <>A Fire TV or Google TV stick is easier, and plays Dolby Vision.</>,
      };
    case 'appletv':
      return {
        steps: [
          <>Easiest: play on an iPhone, iPad or Mac and choose <B>AirPlay</B> in the player.</>,
          <>For the app itself, open the evsiu Media Apple TV project in <B>Xcode</B> on a Mac.</>,
          <>Pair the Apple TV in <B>Settings › Remotes and Devices › Remote App and Devices</B>, then press <B>Run</B> in Xcode.</>,
          <>Enter <Addr>{addr}</Addr> on the Apple TV and pick your profile.</>,
        ],
        note: <>With a free Apple ID, press Run again every 7 days.</>,
      };
    case 'other':
      return {
        steps: [
          <>Plug a <B>Fire TV</B> or <B>Google TV</B> stick into the TV and follow its steps.</>,
          <>Or cast from your phone: <B>AirPlay</B> or <B>Cast</B> in the player.</>,
        ],
      };
  }
}

export function InstallSection() {
  const [dev, setDev] = useState<InstallDevice>(guessInstallDevice);
  const addr = installAddress();
  const { steps, note } = installSteps(dev, addr);
  return (
    <section className="settings-section install-section" id="install" data-testid="install-section">
      <FocusSection focusKey="SET-install-devices" className="install-devices sg-rail" row testId="install-devices">
        {INSTALL_DEVICES.map((d) => (
          <Focusable
            key={d.id}
            focusKey={`SET-install-${d.id}`}
            className={`rail-chip${dev === d.id ? ' is-selected' : ''}`}
            selected={dev === d.id}
            onEnter={() => setDev(d.id)}
            testId={`install-${d.id}`}
          >
            {d.label}
          </Focusable>
        ))}
      </FocusSection>
      <ol className="install-steps" data-testid="install-steps" data-device={dev}>
        {steps.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ol>
      {note && <p className="install-note">{note}</p>}
    </section>
  );
}
