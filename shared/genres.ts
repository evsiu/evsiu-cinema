// Canonical genres for evsiu Media, with TMDB genre ids (movie + tv) and the words/moods people use for them.
import type { Genre } from './types';

export interface GenreDef extends Genre {
  synonyms: string[];
}

// TMDB genre ids are the public TMDB ids Seerr passes through (`genre` query param on /discover/*).
export const GENRES: GenreDef[] = [
  { id: 'action', name: 'Action', tmdbMovieId: 28, tmdbTvId: 10759, seed: 'g-action', synonyms: ['action', 'actions', 'action-packed', 'explosive', 'adrenaline'] },
  { id: 'adventure', name: 'Adventure', tmdbMovieId: 12, tmdbTvId: 10759, seed: 'g-adventure', synonyms: ['adventure', 'adventures', 'quest', 'epic journey', 'treasure'] },
  { id: 'animation', name: 'Animation', tmdbMovieId: 16, tmdbTvId: 16, seed: 'g-animation', synonyms: ['animation', 'animated', 'cartoon', 'cartoons', 'anime'] },
  { id: 'comedy', name: 'Comedy', tmdbMovieId: 35, tmdbTvId: 35, seed: 'g-comedy', synonyms: ['comedy', 'comedies', 'funny', 'laughs', 'hilarious', 'sitcom', 'sitcoms', 'lighthearted', 'light-hearted'] },
  { id: 'crime', name: 'Crime', tmdbMovieId: 80, tmdbTvId: 80, seed: 'g-crime', synonyms: ['crime', 'heist', 'heists', 'gangster', 'mob', 'detective', 'cop', 'cops'] },
  { id: 'documentary', name: 'Documentary', tmdbMovieId: 99, tmdbTvId: 99, seed: 'g-documentary', synonyms: ['documentary', 'documentaries', 'docs', 'doc', 'docuseries', 'nature', 'true story'] },
  { id: 'drama', name: 'Drama', tmdbMovieId: 18, tmdbTvId: 18, seed: 'g-drama', synonyms: ['drama', 'dramas', 'dramatic', 'tearjerker', 'tearjerkers', 'emotional', 'sad'] },
  { id: 'family', name: 'Family', tmdbMovieId: 10751, tmdbTvId: 10751, seed: 'g-family', synonyms: ['family', 'families', 'kids', 'kid', 'children', 'childrens', 'wholesome'] },
  { id: 'fantasy', name: 'Fantasy', tmdbMovieId: 14, tmdbTvId: 10765, seed: 'g-fantasy', synonyms: ['fantasy', 'magic', 'magical', 'dragons', 'fairy tale'] },
  { id: 'history', name: 'History', tmdbMovieId: 36, tmdbTvId: 10768, seed: 'g-history', synonyms: ['history', 'historical', 'period', 'period piece'] },
  { id: 'horror', name: 'Horror', tmdbMovieId: 27, seed: 'g-horror', synonyms: ['horror', 'scary', 'spooky', 'creepy', 'slasher', 'haunted'] },
  { id: 'music', name: 'Music', tmdbMovieId: 10402, seed: 'g-music', synonyms: ['music', 'musical', 'musicals', 'concert'] },
  { id: 'mystery', name: 'Mystery', tmdbMovieId: 9648, tmdbTvId: 9648, seed: 'g-mystery', synonyms: ['mystery', 'mysteries', 'whodunit', 'whodunnit', 'mind-bending', 'mindbending', 'twisty', 'puzzle'] },
  { id: 'romance', name: 'Romance', tmdbMovieId: 10749, seed: 'g-romance', synonyms: ['romance', 'romantic', 'love story', 'rom-com', 'romcom', 'date night'] },
  { id: 'scifi', name: 'Sci-Fi', tmdbMovieId: 878, tmdbTvId: 10765, seed: 'g-scifi', synonyms: ['sci-fi', 'scifi', 'sci fi', 'science fiction', 'sf', 'space', 'futuristic', 'cyberpunk'] },
  { id: 'thriller', name: 'Thriller', tmdbMovieId: 53, seed: 'g-thriller', synonyms: ['thriller', 'thrillers', 'suspense', 'suspenseful', 'tense', 'edge of my seat'] },
  { id: 'war', name: 'War', tmdbMovieId: 10752, tmdbTvId: 10768, seed: 'g-war', synonyms: ['war', 'military', 'battle'] },
  { id: 'western', name: 'Western', tmdbMovieId: 37, tmdbTvId: 37, seed: 'g-western', synonyms: ['western', 'westerns', 'cowboy', 'cowboys', 'frontier'] },
  { id: 'noir', name: 'Noir', seed: 'g-noir', synonyms: ['noir', 'neo-noir', 'neo noir', 'hardboiled'] },
  { id: 'sports', name: 'Sports', seed: 'g-sports', synonyms: ['sports', 'sport', 'racing', 'match', 'matches'] },
];

/** Moods are not genres; they expand to genres. */
export const MOODS: Record<string, string[]> = {
  'feel-good': ['comedy', 'family'],
  'feel good': ['comedy', 'family'],
  uplifting: ['drama', 'family'],
  cozy: ['comedy', 'family'],
  dark: ['crime', 'thriller'],
  gritty: ['crime', 'thriller'],
  'slow burn': ['drama', 'mystery'],
  cerebral: ['scifi', 'mystery'],
  'date-night': ['romance', 'comedy'],
};

export function genreById(id: string): GenreDef | undefined {
  return GENRES.find((g) => g.id === id);
}

function genreByName(name: string): GenreDef | undefined {
  const n = name.toLowerCase();
  return GENRES.find((g) => g.name.toLowerCase() === n || g.synonyms.includes(n));
}

/** Map a TMDB genre id (movie or tv) to our canonical genre(s). */
/** TV-only TMDB genres (Kids → Family, Reality) have no GENRES entry */
export function genresFromTmdb(ids: number[]): string[] {
  const out: string[] = [];
  const add = (n: string) => out.includes(n) || out.push(n);
  for (const id of ids) {
    if (id === 10762) add('Family');
    else if (id === 10764) add('Reality');
    else for (const g of GENRES) {
      if ((g.tmdbMovieId === id || g.tmdbTvId === id) && !out.includes(g.name)) {
        out.push(g.name);
        if (id !== 10759 && id !== 10765 && id !== 10768) break; // combined TV genres map to two of ours
      }
    }
  }
  return out;
}

/** Map a TMDB/Jellyfin genre name ("Science Fiction", "Action & Adventure") to canonical names. */
export function canonicalGenreNames(names: string[]): string[] {
  const out: string[] = [];
  for (const raw of names) {
    const parts = raw.split(/\s*&\s*/);
    for (const p of parts) {
      const g = genreByName(p) ?? (p.toLowerCase() === 'science fiction' ? genreById('scifi') : undefined);
      const name = g ? g.name : p;
      if (!out.includes(name)) out.push(name);
    }
  }
  return out;
}

/**
 * The names Jellyfin (TMDB) files a library title under for one of our genres: films and shows are tagged differently
 * ("Science Fiction" vs "Sci-Fi & Fantasy", "Action" vs "Action & Adventure"), so the NAS lookup asks for all of them.
 */
export function jellyfinGenreNames(g: { id: string; name: string }): string[] {
  const extra: Record<string, string[]> = {
    action: ['Action & Adventure'],
    adventure: ['Action & Adventure'],
    scifi: ['Science Fiction', 'Sci-Fi', 'Sci-Fi & Fantasy'],
    fantasy: ['Sci-Fi & Fantasy'],
    war: ['War & Politics'],
    history: ['War & Politics'],
    family: ['Kids'],
    thriller: ['Suspense'],
    music: ['Musical'],
  };
  return [...new Set([g.name === 'Sci-Fi' ? 'Science Fiction' : g.name, ...(extra[g.id] ?? [])])];
}
