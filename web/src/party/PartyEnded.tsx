// A party link that no longer leads anywhere: one screen for both kinds of link, with a way to the film itself when the link named it
import { useNavigate } from 'react-router-dom';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { PartyScene } from './PartyScene';
import '../styles/party.css';

export function PartyEnded({ play, onRetype }: { /** the title's own play page */ play?: string; /** back to the box, to paste another link */ onRetype?: () => void }) {
  const nav = useNavigate();
  useInitialFocus(play ? 'PARTY-alone' : onRetype ? 'PARTY-retype' : 'PARTY-home', []);
  return (
    <PartyScene className="party-join" testId="party-ended">
      <p className="party-eyebrow">This watch party has ended</p>
      <p className="party-lead">{play ? 'You can still watch it on your own, or ask for a new link.' : 'Ask for a new link to join the next one.'}</p>
      <FocusSection focusKey="PARTY-ended" className="party-actions" row>
        {play && <Focusable className="btn btn-pill" focusKey="PARTY-alone" onEnter={() => nav(play, { replace: true })} testId="party-ended-watch">Watch on my own</Focusable>}
        {onRetype && <Focusable className="btn btn-pill" focusKey="PARTY-retype" onEnter={onRetype} testId="party-ended-retype">Use another link</Focusable>}
        <Focusable className="btn btn-pill" focusKey="PARTY-home" onEnter={() => nav('/')} testId="party-home">Home</Focusable>
      </FocusSection>
    </PartyScene>
  );
}
