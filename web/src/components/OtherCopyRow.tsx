// The title menu's "Get another copy": only there when the copy on the server has neither sound nor subtitles in the viewer's language
// (shared/other-copy.ts). The server looks for one made for other viewers and replaces this one only when it has found it.
import { useEffect, useState } from 'react';
import { lacksLanguage } from '../../../shared/other-copy';
import type { OtherCopyState } from '../../../shared/types';
import { useApp } from '../app/context';
import { Focusable } from '../nav/spatial';
import { Icon } from './Icon';

const LABEL: Record<OtherCopyState['status'], string> = {
  none: 'Get another copy',
  working: 'Looking for another copy',
  ready: 'Another copy is on its way',
  failed: 'No better copy found',
};

export function OtherCopyRow({ itemId, audio, subtitles }: { itemId?: string; audio?: string[]; subtitles?: string[] }) {
  const { settings, source } = useApp();
  const [st, setSt] = useState<OtherCopyState>();
  const lacks = !!itemId && !!source.requestOtherCopy && lacksLanguage(audio, subtitles, [settings.defaultAudioLang, settings.defaultSubtitleLang].filter((l) => l !== 'off'));
  // opened again, or on another device, while one is being looked for
  useEffect(() => {
    if (!lacks) return;
    let on = true;
    void source.otherCopy?.(itemId!).then((s) => on && setSt(s), () => undefined);
    return () => {
      on = false;
    };
  }, [lacks, itemId, source]);
  const working = st?.status === 'working';
  useEffect(() => {
    if (!working) return;
    const k = setInterval(() => void source.otherCopy?.(itemId!).then(setSt, () => undefined), 5_000);
    return () => clearInterval(k);
  }, [working, itemId, source]);
  if (!lacks) return null;
  const label = LABEL[st?.status ?? 'none'];
  const press = () => {
    if (working || st?.status === 'ready') return;
    setSt({ status: 'working' });
    void source.requestOtherCopy!(itemId!).then(setSt, () => setSt({ status: 'failed' }));
  };
  return (
    <Focusable className="tmenu-row" label={label} onEnter={press} testId="menu-other-copy">
      <span>{label}</span>
      <Icon name="restart" size={20} />
    </Focusable>
  );
}
