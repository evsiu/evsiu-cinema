import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './Icon';
import { Focusable, FocusSection, setFocus } from '../nav/spatial';
import { load, save } from '../data/store';
import { ABC_ROWS, composeHangul, IME_LABEL, IME_NAME, IME_ORDER, KO_ROWS, kanaCandidates, loadPinyin, pinyinCandidates, romajiToKana, type Candidate, type ImeMode } from './ime/ime';

// The TV search keyboard: a compact grid instead of one long line of 38 keys. Measured over 85 real searches
// (titles, people, "90s sci fi"), the line took 12.3 D-pad presses per letter; this 6 x 6 ABC grid takes 4.4, QWERTY 5.1.
// Every move inside the grid is worked out from the key's row and column (no page-wide geometry search per press, which
// is what a Fire TV stick spends its time on). Leaving the grid (Right from the last column, Up from the top row) goes
// to the page's normal spatial navigation, so Right lands on the suggestions / results beside the keyboard.
// The language key switches the grid between English, Chinese (pinyin, Simplified or Traditional), Japanese (kana) and
// Korean (Hangul); Chinese and Japanese pick from a candidate row between the top keys and the letters.

type Act = 'space' | 'del' | 'clear' | 'lang' | 'mic' | 'cand' | 'more';
type Cell = { id: string; label: string; span: number; act?: Act; cand?: Candidate };

/** candidate pages that fit the keyboard's width: at most 5 picks, about 11 characters in all (words take more room) */
function paginate(cands: Candidate[]): Candidate[][] {
  const pages: Candidate[][] = [];
  let cur: Candidate[] = [];
  let width = 0;
  for (const c of cands) {
    const w = [...c.text].length + 1;
    if (cur.length && (cur.length >= 5 || width + w > 12)) (pages.push(cur), (cur = []), (width = 0));
    cur.push(c);
    width += w;
  }
  if (cur.length) pages.push(cur);
  return pages;
}

function actionRow(mic: boolean, mode: ImeMode): Cell[] {
  const lang: Cell = { id: 'lang', label: IME_LABEL[mode], span: 1, act: 'lang' };
  return mic
    ? [{ id: 'space', label: 'Space', span: 2, act: 'space' }, { id: 'del', label: 'Delete', span: 1, act: 'del' }, { id: 'clear', label: 'Clear all', span: 1, act: 'clear' }, lang, { id: 'mic', label: 'Voice search', span: 1, act: 'mic' }]
    : [{ id: 'space', label: 'Space', span: 2, act: 'space' }, { id: 'del', label: 'Delete', span: 2, act: 'del' }, { id: 'clear', label: 'Clear all', span: 1, act: 'clear' }, lang];
}
const letters = (rows: string[]): Cell[][] => rows.map((r) => [...r].map((k) => ({ id: k, label: k, span: 1 })));

/** the grid's cells as a column map: cols[r][c] = the key covering column c of row r (a wide key covers several) */
const columnMap = (rows: Cell[][]): string[][] => rows.map((row) => row.flatMap((cell) => Array.from({ length: cell.span }, () => `KEY-${cell.id}`)));

export const GridKeyboard = memo(function GridKeyboard({
  setQ,
  voice,
  listening,
  onCompose,
}: {
  setQ: (f: (x: string) => string) => void;
  voice?: () => void;
  listening: boolean;
  /** text being composed that is not part of the query yet (pinyin; romaji shown as kana): shown in the field */
  onCompose?: (s: string) => void;
}) {
  const [mode, setMode] = useState<ImeMode>(() => {
    const m = load<ImeMode>('osk-mode', 'en');
    return IME_ORDER.includes(m) ? m : 'en';
  });
  const [comp, setComp] = useState('');
  const [page, setPage] = useState(0);
  const [dictReady, setDictReady] = useState(false);
  const zh = mode === 'zhs' || mode === 'zht';
  useEffect(() => {
    if (zh) void loadPinyin().then(() => setDictReady(true));
  }, [zh]);
  // Korean writes into the query as it composes: how many characters at the end of the query the syllables being built take
  const koShown = useRef(0);
  const lastKey = useRef('KEY-a');

  const cands = useMemo(() => (zh && dictReady ? pinyinCandidates(comp, mode === 'zht') : mode === 'ja' ? kanaCandidates(comp) : []), [zh, dictReady, comp, mode]);
  const paged = useMemo(() => paginate(cands), [cands]);
  const pages = Math.max(1, paged.length);
  const shown = useMemo(() => paged[page] ?? [], [paged, page]);
  useEffect(() => onCompose?.(zh ? comp : mode === 'ja' ? romajiToKana(comp) : ''), [comp, mode, zh, onCompose]);

  const rows = useMemo(() => {
    const out: Cell[][] = [actionRow(!!voice, mode)];
    if (shown.length) {
      const row: Cell[] = shown.map((c, i) => ({ id: `cand-${i}`, label: c.text, span: 1, act: 'cand' as const, cand: c }));
      if (pages > 1) row.push({ id: 'cand-more', label: 'More', span: 1, act: 'more' });
      out.push(row);
    }
    out.push(...letters(mode === 'ko' ? KO_ROWS : ABC_ROWS));
    return out;
  }, [voice, mode, shown, pages]);
  const cols = useMemo(() => columnMap(rows), [rows]);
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
    if (c < 0) return dir !== 'left';
    if (c >= row.length) {
      if (dir === 'right') return true;
      c = row.length - 1; // a shorter row (the candidates, Korean's last row): the nearest key at its end
    }
    lastColRef.current = dir === 'up' || dir === 'down' ? c : -1;
    setFocus(row[c]!);
    return false;
  };

  // ---- typing
  const koWrite = (jamo: string) => {
    const text = composeHangul(jamo);
    const n = koShown.current;
    koShown.current = text.length;
    setQ((x) => x.slice(0, x.length - n) + text);
  };
  /** what is being composed becomes part of the query (half-typed pinyin, which is no word yet, is dropped) */
  const commit = () => {
    koShown.current = 0;
    if (mode === 'ja' && comp) {
      const k = kanaCandidates(comp)[0];
      if (k) setQ((x) => x + k.text);
    }
    setComp('');
    setPage(0);
  };
  const setCompTo = (next: string) => {
    setComp(next);
    setPage(0);
    if (mode === 'ko') koWrite(next);
  };
  const pick = (c: Candidate) => {
    setQ((x) => x + c.text);
    const rest = comp.slice(c.used);
    setComp(rest);
    setPage(0);
    // the candidate row goes when nothing is left to pick from: the ring returns to the last letter
    if (!rest) setTimeout(() => setFocus(lastKey.current), 0);
  };
  const press = (cell: Cell) => () => {
    if (cell.act === 'cand' && cell.cand) return pick(cell.cand);
    if (cell.act === 'more') return setPage((p) => (p + 1) % pages);
    if (cell.act === 'space') {
      if (comp && (zh || mode === 'ja')) {
        if (cands[0]) pick(cands[0]);
        return;
      }
      commit();
      return setQ((x) => (x && !x.endsWith(' ') ? x + ' ' : x));
    }
    if (cell.act === 'del') {
      if (comp) return setCompTo(comp.slice(0, -1));
      return setQ((x) => x.slice(0, -1));
    }
    if (cell.act === 'clear') {
      koShown.current = 0;
      setComp('');
      setPage(0);
      return setQ(() => '');
    }
    if (cell.act === 'lang') {
      commit();
      const next = IME_ORDER[(IME_ORDER.indexOf(mode) + 1) % IME_ORDER.length]!;
      save('osk-mode', next);
      setMode(next);
      return;
    }
    if (cell.act === 'mic') return voice?.();
    lastKey.current = `KEY-${cell.id}`;
    const k = cell.id;
    if (mode === 'ko') return setCompTo(comp + k);
    if (zh || mode === 'ja') {
      if (/[0-9]/.test(k)) {
        // 1-5 pick from the candidate row (the classic pinyin keyboard); otherwise a digit types itself
        const i = Number(k) - 1;
        if (comp && zh && shown[i]) return pick(shown[i]!);
        commit();
        return setQ((x) => x + k);
      }
      return setCompTo(comp + k);
    }
    setQ((x) => x + k);
  };
  const testIdOf = (cell: Cell) => (cell.act === 'del' ? 'kb-delete' : `kb-${cell.id}`);
  const iconOf = (cell: Cell) => (cell.act === 'space' ? 'space' : cell.act === 'del' ? 'backspace' : cell.act === 'clear' ? 'close' : cell.act === 'mic' ? 'mic' : null);
  const labelOf = (cell: Cell) => (cell.act === 'lang' ? `Keyboard: ${IME_NAME[mode]}. Press to switch language` : cell.act === 'more' ? `More choices, ${page + 1} of ${pages}` : cell.label);
  const composing = zh || mode === 'ja';
  return (
    <FocusSection focusKey="OSK" className={`osk-grid osk-${mode}`} ariaLabel="Keyboard" testId="search-keyboard">
      {rows.map((row, r) => {
        const kind = row[0]?.act === 'space' ? 'acts' : row[0]?.act === 'cand' ? 'cands' : `l${r}`;
        return (
          <div className={`osk-row${kind === 'acts' ? ' osk-acts' : kind === 'cands' ? ' osk-cands' : ''}`} key={kind}>
            {row.map((cell) => {
              const ic = iconOf(cell);
              return (
                <Focusable
                  key={cell.id}
                  focusKey={`KEY-${cell.id}`}
                  className={`osk-key${ic || cell.act === 'lang' ? ' osk-act' : ''}${cell.act === 'cand' ? ' osk-cand' : ''}${cell.act === 'lang' ? ' osk-lang' : ''}${cell.act === 'mic' && listening ? ' listening' : ''}`}
                  style={cell.span > 1 ? { gridColumn: `span ${cell.span}` } : undefined}
                  onEnter={press(cell)}
                  onArrow={arrow(`KEY-${cell.id}`)}
                  label={labelOf(cell)}
                  testId={testIdOf(cell)}
                >
                  {ic ? <Icon name={ic} size={20} /> : cell.act === 'more' ? <Icon name="chevronRight" size={18} /> : cell.label}
                </Focusable>
              );
            })}
          </div>
        );
      })}
      {/* the candidate row's place is kept while Chinese / Japanese is on, so the letters never jump when it comes and goes */}
      {composing && !shown.length && <div className="osk-row osk-cands osk-cands-empty" aria-hidden="true" />}
    </FocusSection>
  );
});
