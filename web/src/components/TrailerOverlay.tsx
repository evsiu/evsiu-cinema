// The title page's Trailer button for a YouTube (TMDB) trailer: a full-screen overlay player — the privacy-enhanced
// youtube-nocookie embed with its own controls, a Close button, Esc / Back to leave. (A Jellyfin local trailer plays
// in the app's player instead: /play/:id?extra=trailer.)
import { useEffect } from 'react';
import { Icon } from './Icon';
import { youtubeEmbedUrl } from '../../../shared/links';
import { Focusable, FocusSection, getCurrentFocusKey, setFocus, useBackHandler, useInitialFocus } from '../nav/spatial';


export function TrailerOverlay({ ytKey, title, onClose }: { ytKey: string; title: string; onClose: () => void }) {
  useBackHandler(onClose);
  useInitialFocus('TRAILER-close', []);
  useEffect(() => {
    const before = getCurrentFocusKey();
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
      setTimeout(() => before && document.querySelector(`[data-fk="${before}"]`) && setFocus(before), 30);
    };
  }, []);
  return (
    <div className="trailer-overlay" role="dialog" aria-modal="true" aria-label={`${title} — trailer`} data-testid="trailer-overlay">
      <iframe
        className="trailer-frame"
        src={youtubeEmbedUrl(ytKey)}
        title={`${title} — trailer`}
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
        allowFullScreen
        referrerPolicy="strict-origin-when-cross-origin"
        data-testid="trailer-frame"
      />
      <FocusSection focusKey="TRAILER" className="trailer-bar" row boundary>
        <Focusable focusKey="TRAILER-close" className="btn btn-pill trailer-close" onEnter={onClose} label="Close trailer" testId="trailer-close">
          <Icon name="close" size={20} /> Close
        </Focusable>
      </FocusSection>
    </div>
  );
}
