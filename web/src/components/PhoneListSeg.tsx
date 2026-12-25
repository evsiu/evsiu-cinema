// My List and Downloads share one place on a phone (its bottom bar is full): two halves at the top of both pages. Other layouts have a Downloads tab.
import { useNavigate } from 'react-router-dom';
import '../styles/phone-list.css';

const HALVES = [['/mylist', 'My List'], ['/downloads', 'Downloads']] as const;

export function PhoneListSeg({ on }: { on: '/mylist' | '/downloads' }) {
  const nav = useNavigate();
  return (
    <nav className="phone-seg glass" aria-label="My List and Downloads">
      {HALVES.map(([path, label]) => (
        <button key={path} type="button" className={on === path ? 'on' : undefined} aria-current={on === path ? 'page' : undefined} data-testid={`phone-seg-${path.slice(1)}`} onClick={() => on !== path && nav(path, { replace: true })}>{label}</button>
      ))}
    </nav>
  );
}
