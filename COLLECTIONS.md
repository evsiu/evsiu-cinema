# Collections and seasonal programming

How evsiu Media organises titles beyond the broad genre rows: micro-genres, moods, occasions, acclaim, eras,
franchise and studio hubs, and seasonal rows that only show while their season is on. The registry is
`shared/catalog/collections.ts` and the planner is `shared/catalog/collections-plan.ts`. The BFF side is
`server/src/catalog/collections.ts`, and the UI is in `web/src/components/Seasonal*.tsx`.

## What the big services do

- **Netflix: thousands of micro-genres.** Netflix uses internal "altgenre" categories such as "Sci-Fi Thrillers",
  "Romantic Comedies", "Korean TV Shows", "Classic Westerns" and "Stand-Up Comedy". You can open each one at
  `netflix.com/browse/genre/<code>`, and Home picks a personalised handful of them each day
  ([TechRadar](https://techradar.com/how-to/how-to-use-netflix-secret-codes),
  [Inverse](https://www.inverse.com/article/45132-netflix-secret-codes-list)). The holiday catalogue alone has more
  than 20 sub-rows, from "Festive Romance" and "Christmas Family Animation" to "Feel-Good Christmas Films" and
  "Twisted Christmas"
  ([What's on Netflix](https://www.whats-on-netflix.com/news/definitive-list-of-netflix-christmas-category-codes)).
  "Because you watched" rows and per-member row selection and artwork make the page personal
  ([QCon: Artwork Personalization @Netflix](https://archive.qconsf.com/node/110208)).
- **Disney+: brand and franchise hubs.** Brand tiles (Disney, Pixar, Marvel, Star Wars, National Geographic) sit at
  the top of Home, and each opens a hub. Editorial collections have their own visual identity, and an
  "Inline Hero" puts one featured collection right on Home
  ([Disney Streaming tech blog](https://medium.com/disney-streaming/introducing-our-latest-ux-enhancements-for-disney-f7c93a4e38cb)).
- **Seasonal hubs.** Hulu runs **Huluween** and Disney+ runs **Hallowstream**, a Halloween collection grouped into
  traditions, eerie episodes and "further frights"
  ([Disney+ press](https://press.disneyplus.com/news/trick-or-stream-disney-bundle-is-the-ultimate-home-of-halloween-with-huluween-and-hallowstream)).
  Max's "House of Halloween" is sorted **by scare level**: "Sweet Treat" (family), "Scary, But Not Scary-Scary" and
  "Haunt Your Dreams" ([Cord Cutters News](https://cordcuttersnews.com/maxs-new-house-of-halloween-section-offers-thrills-and-chills-for-spooky-season/)).
  Paramount+'s **Peak Screaming** portal splits into sub-genre carousels: "Slash Hits", "Buried Gems",
  "Family Fright Night" and "Chilling Classics" ([Paramount+](https://www.ick.com/?p=129878)). At Christmas, services
  mix catalogue classics, recent holiday hits and new originals. In the week of Dec 19–25, 2022, 8 of the top 10
  streamed films were Christmas titles
  ([Reelgood](https://data.reelgood.com/decking-the-halls-with-the-hallmark-channels-game-plan-reelgood-analyses-the-holiday-movie-programming-strategies-of-the-major-u-s-streaming-services)).
  Heritage and awareness months have collections every year: Black History Month, Pride, and Hispanic Heritage Month
  ([Cord Cutters News](https://cordcuttersnews.com/8-black-history-month-streaming-collections-you-shouldnt-miss-free-paid/),
  [Out](https://www.out.com/gay-entertainment/streaming-services-pride-month-2024-ranking),
  [al día](https://www.aldianews.com/en/culture/screen/hispanic-heritage-month)). Halloween guides for every service
  are collected by [Rotten Tomatoes](https://editorial.rottentomatoes.com/article/halloween-programming-guide-2025).
- **Awards.** Apple TV and others group Oscar winners and nominees during awards season
  ([The Mac Observer](https://macobserver.com/appletv/apple-tv-oscar-winners-and-nominees-complete-list-2021-2026)).

### What we took from them

1. **Many small, specific rows beat a few broad ones.** That means micro-genres such as "Heists & Capers",
   "Nordic Noir" and "Short & Sweet", alongside the 14 broad categories.
2. **Hubs for franchises and studios, in release order.** Examples are Star Wars, Middle-earth, Pixar and Ghibli.
3. **Seasons are windows, not permanent rows.** A seasonal row shows near the top of Home only in its window, with
   a hub tile into the rest. Halloween is split by scare level, like Max, so a Kids profile still gets a season row
   ("Not-Too-Scary Halloween").
4. **Rotation.** Home shows a different handful of collections each day, the same all day for a profile. Movies and
   Shows show about 20.
5. **One place to find them all.** The Collections hub (`/collections`) groups every collection under Genres, Moods,
   Occasions, Acclaim, Eras, Franchises, Studios and In Season, and has a search box.

## How a collection is defined (data, not code)

Each entry is a TMDB discover recipe through Seerr. It can use any of these inputs:

- genres, keyword names and company names;
- runtime, vote average, and a vote-count floor and ceiling;
- a release window and original languages;
- a seed title, whose TMDB collection (for sagas) or network (for TV) is read at runtime;
- release months (summer blockbusters opened from May to August, of any year);
- an award (Best Picture, Palme d'Or): every winner, read weekly from Wikidata (`server/src/catalog/awards.ts`), with a
  saved copy for when Wikidata can't answer;
- a curated title list, matched by exact title and year. With keywords beside it, the list comes first and everything
  TMDB tags follows.

Every keyword of a recipe that TMDB has counts. If one can't be asked, the row is "unknown" and the last good one
stays; it is never shown shorter. Season shelves (summer, winter) leave Christmas titles to the Christmas shelves.

**No keyword, company, collection or network id is hard-coded.** They are resolved **by name** through
`/search/keyword`, `/search/company` and seed-title details, then cached for 30 days. If a recipe's names don't
resolve, the collection is hidden. It never falls back to showing a plain genre list under a specific title.

Every row follows the catalog rules:

- it shows only released titles;
- it has a quality floor;
- a title appears in at most 2 rows per page;
- a row needs at least 4 titles or it is hidden;
- Kids profiles get only `kids: true` collections, with discover limited to the profile's ceiling, and every title
  needs a known US certification within it. A title with an unknown certification is hidden.

Seasonal windows are annual `MM-DD` ranges, read on the **America/Phoenix** calendar (UTC−7 all year). New Year wraps
the year. For testing, `?date=YYYY-MM-DD` overrides "today" for the browser tab.

## Speed

Collection rows are **not** part of the Home or Movies snapshot. Each one is fetched when it comes within about 1.5
screens of the viewport (`GET /api/collections/:id`). The server builds it on demand and caches the row for 30 minutes
per collection, kind, kids ceiling and day. It caches discover results for 6 hours and resolved ids for 30 days.
Home's server time is unchanged.

## Decorations

Each season has its own accent colour and a small geometric ornament in the Taliesin and Wright art-glass language.
Examples are a faceted crescent and bat for Halloween, a snow crystal for Christmas, nested squares for Valentine's,
and a laurel star for awards. There is also a very faint backdrop of a dozen drifting motes, animated with
transform and opacity only. The motes are off with reduced motion, glass-lite and the Settings toggle
**Seasonal decorations** (default On). All art is original SVG, with no brand or character imagery.
