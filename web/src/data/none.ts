// What a page shows in place of a list it could not read and has never had (useData's `onError`): one object each, so nothing re-renders.
import type { SportNewsItem } from '../../../shared/sports';
import type { LiveChannel, RecordingsData, SportsEvent } from '../../../shared/types';

export const NO_CHANNELS: LiveChannel[] = [];
export const NO_RECORDINGS: RecordingsData = { recordings: [], scheduled: [], series: [] };
export const NO_NEWS: SportNewsItem[] = [];
export const NO_EVENTS: SportsEvent[] = [];
