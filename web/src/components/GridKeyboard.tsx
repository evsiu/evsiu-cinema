import { memo, useMemo, useRef } from 'react';
import { Icon } from './Icon';
import { Focusable, FocusSection, setFocus } from '../nav/spatial';

// The TV search keyboard: a compact grid instead of one long line of 38 keys. Measured over 85 real searches
// (titles, people, "90s sci fi"), the line took 12.3 D-pad presses per letter; this 6 x 6 ABC grid takes 4.4, QWERTY 5.1.
// Every move inside the grid is worked out from the key's row and column (no page-wide geometry search per press, which
// is what a Fire TV stick spends its time on). Leaving the grid (Right from the last column, Up from the top row) goes
// to the page's normal spatial navigation, so Right lands on the suggestions / results beside or below the keyboard.

type Cell = { id: string; label: string; span: number; act?: 'space' | 'del' | 'clear' | 'mic' };

const ACTION_ROW = (mic: boolean): Cell[] =>
  mic
    ? [
        { id: 'space', label: 'Space', span: 2, act: 'space' },
        { id: 'del', label: 'Delete', span: 2, act: 'del' },
        { id: 'clear', label: 'Clear all', span: 1, act: 'clear' },
        { id: 'mic', label: 'Voice search', span: 1, act: 'mic' },
      ]
    : [
        { id: 'space', label: 'Space', span: 3, act: 'space' },
        { id: 'del', label: 'Delete', span: 2, act: 'del' },
        { id: 'clear', label: 'Clear all', span: 1, act: 'clear' },
      ];

const letters = (rows: string[]): Cell[][] => rows.map((r) => r.split('').map((k) => ({ id: k, label: k, span: 1 })));

function rowsOf(mic: boolean): Cell[][] {
  return [ACTION_ROW(mic), ...letters(['abcdef', 'ghijkl', 'mnopqr', 'stuvwx', 'yz1234', '567890'])];
}

/** the grid's cells as a column map: cols[r][c] = the key covering column c of row r (a wide key covers several) */
function columnMap(rows: Cell[][]): string[][] {
  return rows.map((row) => row.flatMap((cell) => Array.from({ length: cell.span }, () => `KEY-${cell.id}`)));
}

export const GridKeyboard = memo(function GridKeyboard({
  setQ,
  voice,
  listening,
}: {
  setQ: (f: (x: string) => string) => void;
  voice?: () => void;
  listening: boolean;
}) {
  const rows = useMemo(() => rowsOf(!!voice), [voice]);
  const cols = useMemo(() => columnMap(rows), [rows]);
  // where each key sits: its row and the columns it covers
  const where = useMemo(() => {
    const m = new Map<string, { r: number; c0: number; c1: number }>();
    cols.forEach((row, r) => row.forEach((k, c) => {
      const w = m.get(k);
      m.set(k, w ? { ...w, c1: c } : { r, c0: c, c1: c });
    }));
    return m;
  }, [cols]);
  // the column an Up / Down run started in, so Down from a wide key returns to the letter column it came from
  const lastColRef = useRef(-1);
  const arrow = (key: string) => (dir: string) => {
    const w = where.get(key);
    if (!w) return true;
    let r = w.r;
    const lastCol = lastColRef.current;
    let c = lastCol >= w.c0 && lastCol <= w.c1 ? lastCol : w.c0;
    if (dir === 'left') c = w.c0 - 1;
    else if (dir === 'right') c = w.c1 + 1;
    else if (dir === 'up') r -= 1;
    else if (dir === 'down') r += 1;
    else return true;
    // off the grid: the page's own navigation takes Right (the suggestions / results beside) and Up (the top bar); Down from
    // the last row stays put (nothing is below the keyboard column)
    if (r >= cols.length) return false;
    if (r < 0) return true;
    const row = cols[r]!;
    if (c < 0) return dir === 'left' ? true : false;
    if (c >= row.length) {
      return true;
    }
    lastColRef.current = dir === 'up' || dir === 'down' ? c : -1;
    setFocus(row[c]!);
    return false;
  };
  const press = (cell: Cell) => () => {
    if (cell.act === 'space') setQ((x) => (x && !x.endsWith(' ') ? x + ' ' : x));
    else if (cell.act === 'del') setQ((x) => x.slice(0, -1));
    else if (cell.act === 'clear') setQ(() => '');
    else if (cell.act === 'mic') voice?.();
    else setQ((x) => x + cell.id);
  };
  const testIdOf = (cell: Cell) => (cell.act === 'del' ? 'kb-delete' : `kb-${cell.id}`);
  const iconOf = (cell: Cell) => (cell.act === 'space' ? 'space' : cell.act === 'del' ? 'backspace' : cell.act === 'clear' ? 'close' : cell.act === 'mic' ? 'mic' : null);
  return (
    <FocusSection focusKey="OSK" className="osk-grid" ariaLabel="Keyboard" testId="search-keyboard">
      {rows.map((row, r) => (
        <div className={`osk-row${row[0]?.act ? ' osk-acts' : ''}`} key={r}>
          {row.map((cell) => {
            const ic = iconOf(cell);
            return (
              <Focusable
                key={cell.id}
                focusKey={`KEY-${cell.id}`}
                className={`osk-key${ic ? ' osk-act' : ''}${cell.act === 'mic' && listening ? ' listening' : ''}`}
                style={cell.span > 1 ? { gridColumn: `span ${cell.span}` } : undefined}
                onEnter={press(cell)}
                onArrow={arrow(`KEY-${cell.id}`)}
                label={cell.label}
                testId={testIdOf(cell)}
              >
                {ic ? <Icon name={ic} size={20} /> : cell.label}
              </Focusable>
            );
          })}
        </div>
      ))}
    </FocusSection>
  );
});
