// Settings > Voice (Alexa): the set-up state from GET /api/alexa/status, and Unlink. Hidden when the source has no BFF (the demo)
// or the server has no Alexa set-up at all (nothing here would do anything).
import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { Focusable, FocusSection } from '../nav/spatial';
import { statusLine, type VoiceStatus } from './voice';

interface VoiceApi {
  voiceStatus(): Promise<VoiceStatus>;
  voiceUnlink(): Promise<void>;
}

export function VoiceSettings() {
  const { source, toast } = useApp();
  const api = source as unknown as Partial<VoiceApi>;
  const [st, setSt] = useState<VoiceStatus | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (typeof api.voiceStatus !== 'function') return;
    let off = false;
    api.voiceStatus().then((s) => !off && setSt(s)).catch(() => undefined);
    return () => {
      off = true;
    };
  }, [api, n]);
  if (!st || !st.requested) return null;
  return (
    <section className="settings-section" id="voice" data-testid="voice-settings">
      <h2 className="row-title">Voice (Alexa)</h2>
      <FocusSection focusKey="SETTINGS-voice" className="settings-list">
        <Focusable className="setting" onEnter={() => setN(n + 1)} testId="voice-status">
          <span>Status</span>
          <span className="setting-val">{statusLine(st)}</span>
        </Focusable>
        {st.last && (
          <Focusable className="setting" onEnter={() => setN(n + 1)} testId="voice-last">
            <span>Last request</span>
            <span className="setting-val">{`${st.last.intent || st.last.type} · ${st.last.result} · ${new Date(st.last.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`}</span>
          </Focusable>
        )}
        {st.linked && typeof api.voiceUnlink === 'function' && (
          <Focusable
            className="setting"
            onEnter={() => {
              void api.voiceUnlink!().then(() => (toast('Alexa unlinked', 'ok'), setN(n + 1)));
            }}
            testId="voice-unlink"
          >
            <span>Unlink Alexa from this profile</span>
          </Focusable>
        )}
      </FocusSection>
    </section>
  );
}
