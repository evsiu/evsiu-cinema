// Netflix's official Top 10 (Tudum TSVs), fetched 2026-10-13: the US chart and the four global lists for the week of
// 2026-10-04. Real titles and ranks only — no synopses or artwork (those come from TMDB when a key is connected).
// Source: https://www.netflix.com/tudum/top10/data/all-weeks-countries.tsv and all-weeks-global.tsv
export const NETFLIX_SNAPSHOT = {
 "source": "Netflix Tudum official Top 10 TSVs (https://www.netflix.com/tudum/top10/data/all-weeks-countries.tsv, all-weeks-global.tsv, most-popular.tsv), fetched 2026-10-13",
 "week": "2026-10-04",
 "us": {
  "films": [
   "UNABOMBER",
   "The Widower: 'Til Death Do Us Part",
   "Doing Life",
   "The Breadwinner",
   "Horton Hears a Who!",
   "The Thicket",
   "What's Your Number?",
   "Seduced by His Lies",
   "Demon Slayer: Kimetsu no Yaiba Infinity Castle I",
   "Top Gun: Maverick"
  ],
  "tv": [
   [
    "A Different World",
    "Season 1"
   ],
   [
    "East of Eden",
    "Limited Series"
   ],
   [
    "Wonka's The Golden Ticket",
    "Season 1"
   ],
   [
    "The Great British Baking Show",
    "Collection 14"
   ],
   [
    "Monster: The Lizzie Borden Story",
    "Season 1"
   ],
   [
    "Murder in a Small Town",
    "Season 1"
   ],
   [
    "Raw",
    "September 28, 2026"
   ],
   [
    "Ms. Rachel",
    "Season 3"
   ],
   [
    "Danny Go!",
    "Season 2"
   ],
   [
    "LEGO ONE PIECE",
    "Season 1"
   ]
  ]
 },
 "global": {
  "films_en": [
   "UNABOMBER",
   "The Widower: 'Til Death Do Us Part",
   "Doing Life",
   "The Breadwinner",
   "The Equalizer 3",
   "The Mummy",
   "The Whisper Man",
   "What's Your Number?",
   "A Minecraft Movie",
   "KPop Demon Hunters"
  ],
  "films_non_en": [
   "Demon Slayer: Kimetsu no Yaiba Infinity Castle I",
   "What a Father!",
   "Crazy Rich, Incredibly Broke",
   "The Secret Woman",
   "Facing El Chapo",
   "Unhappily Ever After",
   "Vishwanath & Sons",
   "Schumacher ’94 — The Birth of a Legend",
   "Irumudi",
   "Modha Rathri"
  ],
  "tv_en": [
   "East of Eden",
   "Monster: The Lizzie Borden Story",
   "A Different World",
   "Wonka's The Golden Ticket",
   "LEGO ONE PIECE",
   "The Gentlemen (S2)",
   "Crew Girl",
   "Raw",
   "The Gentlemen (S1)",
   "Gabby's Dollhouse"
  ],
  "tv_non_en": [
   "Not a Stranger",
   "Shaque: Trust No One",
   "The Final Problem",
   "Minerva Academy",
   "Plastic Beauty",
   "Habeas Corpus",
   "Irreplaceable",
   "STEEL BALL RUN JoJo’s Bizarre Adventure",
   "The Great Indian Kapil Show",
   "The Perfect Lie"
  ]
 }
} as const;
