// Keys inside the party's chat (panel, TV overlay, phone remote).
import type { KeyboardEvent } from 'react';
import { isBackKey } from '../nav/keys';

/** keys typed in the panel stay in it (letters are chat, not player shortcuts), except Back: from the chat box it only
 *  leaves the box (the next Back works as anywhere else in the player); anywhere else in the panel it is the player's
 *  Back. It used to be swallowed too, so a party left the person stuck in the player */
export function panelKey(e: KeyboardEvent) {
  if (!isBackKey(e.nativeEvent)) return e.stopPropagation();
  const t = e.target as HTMLElement;
  if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') {
    e.preventDefault();
    e.stopPropagation();
    t.blur();
  }
}

