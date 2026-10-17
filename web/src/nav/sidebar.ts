// Sidebar state (tvOS 17.2+ TV app): hidden until focus moves into it (Left at the first column, or Back on a
// top-level page), then content dims 40 % and shifts 24 px. Leaving it (Right / selecting an item / Back) restores
// the focus you had in the content.
import { doesFocusableExist, getCurrentFocusKey, setFocus } from './spatial';

let open = false;
let restoreKey: string | null = null;
const subs = new Set<(open: boolean) => void>();

function set(v: boolean) {
  if (open === v) return;
  open = v;
  document.documentElement.classList.toggle('sidebar-open', v);
  subs.forEach((f) => f(v));
}

export const sidebar = {
  isOpen: () => open,
  subscribe(f: (open: boolean) => void): () => void {
    subs.add(f);
    return () => void subs.delete(f);
  },
  /** called when focus lands on a sidebar item (Left from the first column) */
  entered(prevKey: string | null) {
    if (!open && prevKey && !prevKey.startsWith('SB-')) restoreKey = prevKey;
    set(true);
  },
  /** open from Back / a menu button: focus the active item */
  open(activeKey: string) {
    const k = getCurrentFocusKey();
    if (k && !k.startsWith('SB-')) restoreKey = k;
    set(true);
    if (doesFocusableExist(activeKey)) setFocus(activeKey);
  },
  /** close and give focus back to where it was in the content */
  close(restore = true) {
    set(false);
    if (restore) {
      if (restoreKey && doesFocusableExist(restoreKey)) setFocus(restoreKey);
      else {
        // nothing remembered (opened with Back before anything was focused): first focusable in the content
        const k = (document.querySelector('.main [data-fk]') as HTMLElement | null)?.dataset.fk;
        if (k) setFocus(k);
      }
    }
    restoreKey = null;
  },
};

/** focus key of the content element focused before the sidebar opened (for tests / the Back handler) */
export const lastContentKey = () => restoreKey;
