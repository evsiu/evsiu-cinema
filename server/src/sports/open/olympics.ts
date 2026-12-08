// Olympics (kinds olympics-medals, olympics-schedule). ESPN has no Olympics feed, so this reads Wikipedia's wikitext (CC BY-SA 4.0, keyless,
// index.php?action=raw, one request per article, kept long): the medal tables of past Games are written with the {{Medals table}} template as
// "| gold_USA = 40 | silver_USA = 44 | bronze_USA = 42", and the LA 2028 calendar as a table with one <!--day--> marker per cell. Both layouts were
// read from the live articles on 2026-11-05 (tests/fixtures/open/wikipedia_*.txt are those pages' real wikitext). An article whose layout changed is a
// ShapeError (two in a row hide the module), never a half-empty table. Only whitelisted article titles are ever requested.
import type { MedalRow, MedalTable, OlympicsDay, OlympicsGamesOption, OlympicsSchedule } from '../../../../shared/sports-data';
import { OpenCtx, ShapeError, type Loaded } from './ctx';

const RAW = 'https://en.wikipedia.org/w/index.php?action=raw&title=';
export const wikiRawUrl = (title: string): string => `${RAW}${encodeURIComponent(title)}`;

interface GamesDef extends OlympicsGamesOption { title: string }
/** completed Games only (a table is final); newest first. The default is the first. */
export const MEDAL_GAMES: GamesDef[] = [
  { id: 'milan-cortina-2026', label: 'Milano Cortina 2026', kind: 'winter', para: false, year: 2026, title: '2026_Winter_Olympics_medal_table' },
  { id: 'milan-cortina-2026-para', label: 'Milano Cortina 2026 Paralympics', kind: 'winter', para: true, year: 2026, title: '2026_Winter_Paralympics_medal_table' },
  { id: 'paris-2024', label: 'Paris 2024', kind: 'summer', para: false, year: 2024, title: '2024_Summer_Olympics_medal_table' },
  { id: 'paris-2024-para', label: 'Paris 2024 Paralympics', kind: 'summer', para: true, year: 2024, title: '2024_Summer_Paralympics_medal_table' },
  { id: 'beijing-2022', label: 'Beijing 2022', kind: 'winter', para: false, year: 2022, title: '2022_Winter_Olympics_medal_table' },
  { id: 'tokyo-2020', label: 'Tokyo 2020', kind: 'summer', para: false, year: 2020, title: '2020_Summer_Olympics_medal_table' },
];
const option = (g: GamesDef): OlympicsGamesOption => ({ id: g.id, label: g.label, kind: g.kind, para: g.para, year: g.year });

// IOC codes -> names. A code that is not here is shown as the code itself (never dropped).
const NOC: Record<string, string> = {
  AFG: 'Afghanistan', ALB: 'Albania', ALG: 'Algeria', AND: 'Andorra', ANG: 'Angola', ARG: 'Argentina', ARM: 'Armenia', ARU: 'Aruba', AUS: 'Australia', AUT: 'Austria', AZE: 'Azerbaijan', BAH: 'Bahamas', BAR: 'Barbados', BDI: 'Burundi', BEL: 'Belgium', BER: 'Bermuda', BIH: 'Bosnia and Herzegovina', BLR: 'Belarus', BOT: 'Botswana', BRA: 'Brazil', BRN: 'Bahrain', BUL: 'Bulgaria', BUR: 'Burkina Faso',
  CAN: 'Canada', CHI: 'Chile', CHN: 'China', CIV: 'Ivory Coast', CMR: 'Cameroon', COL: 'Colombia', CPV: 'Cape Verde', CRC: 'Costa Rica', CRO: 'Croatia', CUB: 'Cuba', CYP: 'Cyprus', CZE: 'Czechia', DEN: 'Denmark', DJI: 'Djibouti', DMA: 'Dominica', DOM: 'Dominican Republic', ECU: 'Ecuador', EGY: 'Egypt', ERI: 'Eritrea', ESA: 'El Salvador', ESP: 'Spain', EST: 'Estonia', ETH: 'Ethiopia',
  FIJ: 'Fiji', FIN: 'Finland', FRA: 'France', GAB: 'Gabon', GBR: 'Great Britain', GEO: 'Georgia', GER: 'Germany', GHA: 'Ghana', GRE: 'Greece', GRN: 'Grenada', GUA: 'Guatemala', GUI: 'Guinea', GUY: 'Guyana', HAI: 'Haiti', HKG: 'Hong Kong', HON: 'Honduras', HUN: 'Hungary', INA: 'Indonesia', IND: 'India', IRI: 'Iran', IRL: 'Ireland', IRQ: 'Iraq', ISL: 'Iceland', ISR: 'Israel', ISV: 'Virgin Islands', ITA: 'Italy',
  JAM: 'Jamaica', JOR: 'Jordan', JPN: 'Japan', KAZ: 'Kazakhstan', KEN: 'Kenya', KGZ: 'Kyrgyzstan', KOR: 'South Korea', KOS: 'Kosovo', KSA: 'Saudi Arabia', KUW: 'Kuwait', LAT: 'Latvia', LBN: 'Lebanon', LCA: 'Saint Lucia', LIE: 'Liechtenstein', LTU: 'Lithuania', LUX: 'Luxembourg', MAD: 'Madagascar', MAR: 'Morocco', MAS: 'Malaysia', MDA: 'Moldova', MEX: 'Mexico', MGL: 'Mongolia', MKD: 'North Macedonia', MLT: 'Malta', MNE: 'Montenegro', MON: 'Monaco', MOZ: 'Mozambique',
  NAM: 'Namibia', NED: 'Netherlands', NGR: 'Nigeria', NOR: 'Norway', NZL: 'New Zealand', PAK: 'Pakistan', PAN: 'Panama', PAR: 'Paraguay', PER: 'Peru', PHI: 'Philippines', PLE: 'Palestine', POL: 'Poland', POR: 'Portugal', PRK: 'North Korea', PUR: 'Puerto Rico', QAT: 'Qatar', ROU: 'Romania', RSA: 'South Africa', RUS: 'Russia', SEN: 'Senegal', SGP: 'Singapore', SLO: 'Slovenia', SMR: 'San Marino', SRB: 'Serbia', SRI: 'Sri Lanka', SUI: 'Switzerland', SUR: 'Suriname', SVK: 'Slovakia', SWE: 'Sweden', SYR: 'Syria',
  TAN: 'Tanzania', THA: 'Thailand', TJK: 'Tajikistan', TKM: 'Turkmenistan', TPE: 'Chinese Taipei', TTO: 'Trinidad and Tobago', TUN: 'Tunisia', TUR: 'Turkey', UAE: 'United Arab Emirates', UGA: 'Uganda', UKR: 'Ukraine', URU: 'Uruguay', USA: 'United States', UZB: 'Uzbekistan', VEN: 'Venezuela', VIE: 'Vietnam', ZAM: 'Zambia', ZIM: 'Zimbabwe',
  AIN: 'Individual Neutral Athletes', ROC: 'ROC (Russian Olympic Committee)', EOR: 'Refugee Olympic Team', IPC: 'Paralympic Neutral Athletes', RPC: 'Neutral Paralympic Athletes', NPA: 'Neutral Paralympic Athletes', IPA: 'Individual Paralympic Athletes', EUA: 'Unified Team',
};

/** pure: Medals-table wikitext → rows ranked the IOC way (gold, then silver, then bronze; equal records share a rank). NOCs flagged `skip_XXX = yes` are listed unranked. */
export function parseMedalTable(wikitext: string, games: OlympicsGamesOption): MedalTable {
  const by = new Map<string, { gold: number; silver: number; bronze: number }>();
  for (const m of wikitext.matchAll(/\b(gold|silver|bronze)_([A-Z]{3})\s*=\s*(\d+)/g)) {
    const r = by.get(m[2]!) ?? { gold: 0, silver: 0, bronze: 0 };
    r[m[1] as 'gold' | 'silver' | 'bronze'] = Number(m[3]);
    by.set(m[2]!, r);
  }
  if (by.size < 5) throw new ShapeError('wikipedia: no medal table');
  const skipped = new Set([...wikitext.matchAll(/\bskip_([A-Z]{3})\s*=\s*yes/gi)].map((m) => m[1]!.toUpperCase()));
  const rows: MedalRow[] = [...by.entries()].map(([code, v]) => ({ code, name: NOC[code] ?? code, ...v, total: v.gold + v.silver + v.bronze, ...(skipped.has(code) ? { unofficial: true } : {}) }));
  const key = (r: MedalRow): number[] => [r.gold, r.silver, r.bronze];
  const cmp = (a: MedalRow, b: MedalRow): number => b.gold - a.gold || b.silver - a.silver || b.bronze - a.bronze || a.code.localeCompare(b.code);
  rows.sort((a, b) => (a.unofficial ? 1 : 0) - (b.unofficial ? 1 : 0) || cmp(a, b));
  let rank = 0;
  rows.forEach((r, i) => {
    if (r.unofficial) return;
    const p = rows[i - 1];
    if (!p || p.unofficial || key(p).join() !== key(r).join()) rank = i + 1;
    r.rank = rank;
  });
  const ranked = rows.filter((r) => !r.unofficial);
  return { games, options: MEDAL_GAMES.map(option), rows, totals: { gold: ranked.reduce((a, r) => a + r.gold, 0), silver: ranked.reduce((a, r) => a + r.silver, 0), bronze: ranked.reduce((a, r) => a + r.bronze, 0), nocs: ranked.filter((r) => r.total > 0).length } };
}

export const gamesById = (id: string | undefined): GamesDef | undefined => (id ? MEDAL_GAMES.find((g) => g.id === id) : MEDAL_GAMES[0]);

export function olympicsMedals(ctx: OpenCtx, id: string | undefined): Promise<Loaded<MedalTable>> {
  const g = gamesById(id);
  if (!g) throw new ShapeError('unknown games');
  return ctx.load('wikipedia', `olympics:medals:${g.id}`, 'pastSeason', async () => parseMedalTable(await ctx.text(wikiRawUrl(g.title), 20_000), option(g)));
}

// ---- LA 2028 schedule ----
export const LA28_TITLE = '2028_Summer_Olympics';
const LA28_YEAR_MONTH = '2028-07';

/** pure: the wikitext of the 2028 article → the calendar. Gold-medal events per sport per day (a "●" cell is a competition day without a final). */
export function parseLa28Calendar(wikitext: string): OlympicsSchedule {
  const a = wikitext.indexOf('<section begin="Calendar" />');
  const b = wikitext.indexOf('<section end="Calendar" />');
  if (a < 0 || b < a) throw new ShapeError('wikipedia: no calendar section');
  const sports: { name: string; gold: Map<number, number>; comp: Set<number>; total?: number }[] = [];
  let cur: (typeof sports)[number] | undefined;
  for (const line of wikitext.slice(a, b).split('\n')) {
    const link = /\[\[([^\]|]+?) at the 2028 Summer Olympics(?:\|([^\]]+))?\]\]/.exec(line);
    if (link) {
      cur = { name: (link[2] ?? link[1]!).trim(), gold: new Map(), comp: new Set() };
      sports.push(cur);
      continue;
    }
    if (!cur) continue;
    const cell = /^<!--(\d{1,2})-->[|!](?:[^|\n]*\|)?'*(●|\d+)'*\s*$/.exec(line.trim());
    if (cell) {
      const day = Number(cell[1]);
      if (cell[2] === '●') cur.comp.add(day); else if (Number(cell[2]) > 0) cur.gold.set(day, Number(cell[2]));
      continue;
    }
    const total = /^\|'''(\d+)'''\s*$/.exec(line.trim());
    if (total) cur.total = Number(total[1]);
  }
  const found = sports.filter((s) => s.gold.size + s.comp.size > 0);
  if (found.length < 20) throw new ShapeError('wikipedia: calendar layout changed');
  const dayNums = new Set<number>();
  for (const s of found) { for (const d of s.gold.keys()) dayNums.add(d); for (const d of s.comp) dayNums.add(d); }
  const days: OlympicsDay[] = [...dayNums].sort((x, y) => x - y).map((d) => {
    const list = found.map((s) => ({ name: s.name, gold: s.gold.get(d) ?? 0, on: s.gold.has(d) || s.comp.has(d) })).filter((x) => x.on).map(({ name, gold }) => ({ name, gold }));
    list.sort((x, y) => y.gold - x.gold || x.name.localeCompare(y.name));
    return { date: `${LA28_YEAR_MONTH}-${String(d).padStart(2, '0')}`, gold: list.reduce((n, x) => n + x.gold, 0), sports: list };
  });
  const totalEvents = days.reduce((n, d) => n + d.gold, 0);
  return { games: 'Los Angeles 2028', zone: 'America/Los_Angeles', days, sports: found.map((s) => ({ name: s.name, events: [...s.gold.values()].reduce((n, x) => n + x, 0), days: new Set([...s.gold.keys(), ...s.comp]).size })), totalEvents };
}

export function olympicsSchedule(ctx: OpenCtx): Promise<Loaded<OlympicsSchedule>> {
  return ctx.load('wikipedia', 'olympics:la28', 'sourceFile', async () => parseLa28Calendar(await ctx.text(wikiRawUrl(LA28_TITLE), 30_000)));
}
