# Person pages (round zk), 2026-11-06

Branch `zk-people` (from `rel-zj`). Not deployed.

## What a person page is now
- **Header**: portrait (initials fallback), name, primary roles ("Actor, Director") and a "mixed career" pill ("Actor-director"), life line (born / age / place, died), also-known-as, bio clamped to 3 lines with More, IMDb / website links, counts (titles, in your library, years active), role tags with counts (Actor 12 · Director 3 · Writer 2 ...), and a years-active timeline (one thin track per role, a mark per year).
- **Known for** (top 8 by popularity, a lead part outranks a cameo), **Also on your list** (My List / watched / in progress), **Frequent collaborators** (people sharing 2+ titles on the NAS; lazy, after first paint).
- **Filmography**: scope toggle *In your library* (default) / *Everything they've done*; role chips with counts (only roles the person has, primary role first): Acting, Voice, Cameo & extra, Guest roles, Directing, Writing, Producing, Music, Crew, Self & archive; Sort (Newest, Oldest, Popularity, Rating, Library first), Type (movies / shows), Years (decade), Genre, Find (text filter), Clear. Decade headers for 24+ credits when sorted by year; "In your library / Not in your library" headers under Library first; 60 tiles at a time with Show more.
- Tiles: character (cast) or job / role (crew); TV shows "18 eps · 2024", guests "Guest · 2 eps · 2021"; "All" shows one tile per title ("Director · +1"). Non-library tiles open the title page, which already has Get (no new request flow).
- A person with nothing on the NAS opens on Everything and says so. Kids profile: server drops titles over the rating ceiling (existing `kidsSafe`), bio and external links are removed.
- URL state: `?role=directing` (chip) and `?all=1` (scope), so a deep link opens preselected. A deep-linked role that exists only off the NAS switches to Everything.

## Where else
- **Title page** Cast & Crew is grouped: Directed by, Created by, Written by, Cast, Voice cast, Guest stars, Appearing as themselves, Cameos, Produced by, Music by, Cinematography, Edited by, Design. The BFF now sends producers, composer, cinematographer, editor, design (capped per role, `pickTitleCrew`). Tapping a person opens `/person/<id>?role=<chip>`.
- **Search**: result and top-hit person cards show roles and known-for titles; an "Everything / People" chip row appears when people match; in People mode role chips (Actors, Directors, Writers, Composers, with counts; `?in=people&role=director`). The top person hit is counted in People.

## Role classification (shared/people.ts, pinned by tests/unit/people-roles.test.ts)
- Crew by job text first, TMDB department as fallback; assistant / second-unit / casting / script supervisor are Crew even in Directing.
- Cast by character text: archive, voice (`(voice)`, narrator, voice-over, or any role in an Animation title), cameo (uncredited, cameo, extra, background, crowd...), self (self, himself, host...), then TV: 4+ episodes is a series regular, fewer or "guest" is Guest star.
- Primary roles: weighted title counts (cameo / thanks / archive barely count, producer 0.6); a second hat counts at 3+ titles and (5+ or 20% of the first). Up to three.

## Data and API
- `GET /api/person/:id` credits now carry `side`, `episodeCount`, `tmdbDepartment`, `cls {label, chip, regular}`; person carries `roles`, `knownForTitles`; search people carry the same (from TMDB `known_for_department` and `known_for`). Cached by the existing Seerr SWR cache (`seerrPerson`).
- `GET /api/person/:id/collaborators` (new): reads up to 10 NAS titles' cast / crew (cached title details).
- Mock: five new people (actor-director Idris Calloway, composer Lior Abramovitz, voice actor Bram Ostrander, veteran with guest / cameo / self / archive Vera Lindqvist, no-library Quill Arkwright) in `web/src/data/mock/people-fixtures.ts`.
- Person page, its CSS (`styles/people.css`) and Title / Search additions stay in lazy chunks; initial JS budget unchanged.

## Known limits
- `episodeCount` from Seerr `combined_credits` is unverified (the fake in tests has none). Without it a TV cast credit with no "guest" in the part is treated as a regular.
- Jellyfin-only people (`jf-` ids) get a flat Actor filmography (Jellyfin's People API gives no role per item).
- TMDB search results carry only the known-for department and three titles, so People role chips in live search group by that department only.
- The Find box uses a real input: on a TV it opens the system keyboard on Enter; Enter / Esc / Up / Down leave it.
- Collaborators and role chips are not computed for people whose credits are all off the NAS (nothing to compare).
