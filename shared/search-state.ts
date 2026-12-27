// "Search is down": none of the server's indexers can be searched (Prowlarr paused them all, or doesn't answer), so nothing new can be
// found or fetched. The server finds out and recovers by itself (server/src/pipeline/prowlarr-keeper.ts); the app only says so.
export interface SearchState {
  /** epoch ms since when; absent while search works */
  downSince?: number;
}

export const SEARCH_DOWN = 'Search is down right now, so this can’t be fetched yet. It’s tried again by itself as soon as search is back.';
