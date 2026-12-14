// One photo per sport for the Sports v2 league rows (web/src/pages/sportsStill.tsx), in place of v1's ESPN clips: a still with a slow
// push in on its subject ("in") or a slow pull back from it to the scene around it ("out"). Mostly recent, all from Wikimedia Commons under a
// free licence (CC BY / CC BY-SA / CC0 / public domain), each checked by hand on 14 Dec 2026: the file shows what the caption says, the licence
// allows it, and the credit is the author Commons lists. The credit is shown with the photo (CC BY needs it).
// The hive fetches a photo once and serves it resized (server/src/sports/legends.ts); a browser never calls Commons.
// To swap a photo, give it a NEW id (the served image is cached forever per id).
import { leagueById } from './sports';

export interface Legend {
  id: string;
  /** League.sport values this photo stands for (plus the two non-ESPN rows: 'olympics', 'cricket') */
  sports: string[];
  /** the Commons thumbnail the hive fetches (1280 px wide) */
  src: string;
  /** the file's Commons page (licence and full credit) */
  page: string;
  caption: string;
  /** author as Commons lists it */
  credit: string;
  license: string;
  /** the subject, in % of the photo's width and height: the zoom centres on it */
  focus: [number, number];
  /** 'in' = start on the whole scene and push in on the subject; 'out' = start close on the subject and pull back to the scene */
  move: 'in' | 'out';
}

const C = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/';
const P = 'https://commons.wikimedia.org/wiki/File:';

export const LEGENDS: Legend[] = [
  { id: 'football-mahomes-2021', sports: ['football'], src: `${C}b/b6/Patrick_Mahomes_gets_ready_to_snap_the_ball.jpg/1280px-Patrick_Mahomes_gets_ready_to_snap_the_ball.jpg`, page: `${P}Patrick_Mahomes_gets_ready_to_snap_the_ball.jpg`,
    caption: 'Patrick Mahomes, Chiefs at Washington, 2021', credit: 'All-Pro Reels', license: 'CC BY-SA 2.0', focus: [56, 24], move: 'in' },
  { id: 'basketball-lebron-2018', sports: ['basketball'], src: `${C}4/43/LeBron_James_dunk_nets.jpg/1280px-LeBron_James_dunk_nets.jpg`, page: `${P}LeBron_James_dunk_nets.jpg`,
    caption: 'LeBron James, Cavaliers v Nets, 2018', credit: 'Erik Drost', license: 'CC BY 2.0', focus: [50, 28], move: 'in' },
  { id: 'baseball-ohtani-2022', sports: ['baseball'], src: `${C}6/63/Shohei_Ohtani_vs_Orioles_2022.jpg/1280px-Shohei_Ohtani_vs_Orioles_2022.jpg`, page: `${P}Shohei_Ohtani_vs_Orioles_2022.jpg`,
    caption: 'Shohei Ohtani, Angels at Orioles, 2022', credit: 'Mogami Kariya', license: 'CC BY-SA 2.0', focus: [45, 38], move: 'out' },
  { id: 'hockey-ovechkin-cup-2018', sports: ['hockey'], src: `${C}b/b9/Alex_Ovechkin_with_Stanley_Cup.jpg/1280px-Alex_Ovechkin_with_Stanley_Cup.jpg`, page: `${P}Alex_Ovechkin_with_Stanley_Cup.jpg`,
    caption: 'Alex Ovechkin and the Stanley Cup, 2018', credit: 'AlexanderJonesi', license: 'CC BY-SA 2.0', focus: [53, 62], move: 'out' },
  { id: 'soccer-messi-2018', sports: ['soccer'], src: `${C}e/e6/FWC_2018_-_Group_D_-_ARG_v_ISL_-_Messi_penalty_kick.jpg/1280px-FWC_2018_-_Group_D_-_ARG_v_ISL_-_Messi_penalty_kick.jpg`, page: `${P}FWC_2018_-_Group_D_-_ARG_v_ISL_-_Messi_penalty_kick.jpg`,
    caption: 'Lionel Messi’s penalty, Argentina v Iceland, 2018 World Cup', credit: 'Voltmetro', license: 'CC BY-SA 4.0', focus: [54, 64], move: 'in' },
  { id: 'tennis-serena-2013', sports: ['tennis'], src: `${C}b/b0/Serena_Williams_serves_at_the_US_Open_%289665931630%29.jpg/1280px-Serena_Williams_serves_at_the_US_Open_%289665931630%29.jpg`, page: `${P}Serena_Williams_serves_at_the_US_Open_(9665931630).jpg`,
    caption: 'Serena Williams, US Open, 2013', credit: 'Boss Tweed from New York', license: 'CC BY 2.0', focus: [67, 26], move: 'in' },
  { id: 'golf-tiger-rory-2015', sports: ['golf'], src: `${C}8/86/Tigers_Woods_%26_Rory_McIlroy_%2817070607190%29.jpg/1280px-Tigers_Woods_%26_Rory_McIlroy_%2817070607190%29.jpg`, page: `${P}Tigers_Woods_%26_Rory_McIlroy_(17070607190).jpg`,
    caption: 'Tiger Woods and Rory McIlroy, Augusta National, 2015', credit: 'Ryan Schreiber', license: 'CC BY 2.0', focus: [50, 55], move: 'in' },
  { id: 'racing-hamilton-2014', sports: ['racing'], src: `${C}6/65/Lewis_Hamilton_2014_China_Race.jpg/1280px-Lewis_Hamilton_2014_China_Race.jpg`, page: `${P}Lewis_Hamilton_2014_China_Race.jpg`,
    caption: 'Lewis Hamilton, Chinese Grand Prix, 2014', credit: 'emperornie', license: 'CC BY-SA 2.0', focus: [50, 38], move: 'in' },
  { id: 'mma-aldo-mcgregor-2015', sports: ['mma'], src: `${C}e/e6/Jos%C3%A9_Aldo_vs._Conor_McGregor%2C_UFC_189_World_Tour_London.jpg/1280px-Jos%C3%A9_Aldo_vs._Conor_McGregor%2C_UFC_189_World_Tour_London.jpg`, page: `${P}Jos%C3%A9_Aldo_vs._Conor_McGregor,_UFC_189_World_Tour_London.jpg`,
    caption: 'José Aldo and Conor McGregor, UFC 189 world tour, 2015', credit: 'Andrius Petrucenia', license: 'CC BY-SA 2.0', focus: [74, 26], move: 'out' },
  { id: 'rugby-springboks-2022', sports: ['rugby', 'rugby-league'], src: `${C}a/a7/Autumn_Nations_Series_%2722-_Italia_vs_Sudafrica-300_%2852519606230%29.jpg/1280px-Autumn_Nations_Series_%2722-_Italia_vs_Sudafrica-300_%2852519606230%29.jpg`, page: `${P}Autumn_Nations_Series_%2722-_Italia_vs_Sudafrica-300_(52519606230).jpg`,
    caption: 'Italy v South Africa, Autumn Nations Series, 2022', credit: 'Stefano Delfrate', license: 'CC BY-SA 2.0', focus: [52, 36], move: 'in' },
  { id: 'cricket-kohli-2015', sports: ['cricket'], src: `${C}9/9d/2015_CWC_I_v_UAE_02-28_Kohli_%2803%29.JPG/1280px-2015_CWC_I_v_UAE_02-28_Kohli_%2803%29.JPG`, page: `${P}2015_CWC_I_v_UAE_02-28_Kohli_(03).JPG`,
    caption: 'Virat Kohli, India v UAE, 2015 World Cup', credit: 'Bahnfrend', license: 'CC BY-SA 4.0', focus: [72, 64], move: 'in' },
  { id: 'olympics-bolt-2016', sports: ['olympics'], src: `${C}8/88/Usain_Bolt_Rio_100m_final_2016.jpg/1280px-Usain_Bolt_Rio_100m_final_2016.jpg`, page: `${P}Usain_Bolt_Rio_100m_final_2016.jpg`,
    caption: 'Usain Bolt, Rio 2016', credit: 'Fernando Frazão / Agência Brasil', license: 'CC BY 3.0 BR', focus: [18, 22], move: 'out' },
];

const BY_ID = new Map(LEGENDS.map((l) => [l.id, l]));
export const legendById = (id: string): Legend | undefined => BY_ID.get(id);

/** the photo for a league row: by the league's sport; the two rows that are not ESPN leagues ('olympics', 'cricket') by their own id */
export function legendForRow(rowId: string): Legend | undefined {
  const sport = leagueById(rowId)?.sport ?? rowId;
  return LEGENDS.find((l) => l.sports.includes(sport));
}

/** "Photo: Erik Drost · CC BY 2.0" (public-domain photos need no author) */
export const legendCredit = (l: Legend): string => (/^(public domain|pd|cc0)/i.test(l.license) ? l.license : `Photo: ${l.credit} · ${l.license}`);
