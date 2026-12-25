import { describe, expect, it } from 'vitest';
import { availabilityFromSeerr, availabilityLabel, downloadProgress, isPlayable, MediaStatus, parseTimeLeft, RequestStatus } from '../../shared/availability';
import { prepareEventFrom } from '../../shared/api';

describe('Seerr status → availability', () => {
  it('no media info → On demand', () => {
    expect(availabilityFromSeerr(undefined)).toMatchObject({ state: 'ondemand' });
    expect(availabilityLabel(availabilityFromSeerr(undefined))).toBe('On demand');
  });
  it('UNKNOWN(1) and DELETED(7) → On demand', () => {
    expect(availabilityFromSeerr({ status: MediaStatus.UNKNOWN }).state).toBe('ondemand');
    expect(availabilityFromSeerr({ status: MediaStatus.DELETED }).state).toBe('ondemand');
  });
  it('PENDING(2) → Requested; declined request → Unavailable', () => {
    expect(availabilityFromSeerr({ status: MediaStatus.PENDING }).state).toBe('requested');
    expect(availabilityFromSeerr({ status: MediaStatus.PENDING, requests: [{ status: RequestStatus.DECLINED }] })).toMatchObject({ state: 'unavailable', note: 'Declined' });
  });
  it('PROCESSING(3) → Preparing with download progress + eta', () => {
    const a = availabilityFromSeerr({ status: MediaStatus.PROCESSING, downloadStatus: [{ size: 1000, sizeLeft: 250, timeLeft: '00:02:30' }] });
    expect(a).toMatchObject({ state: 'preparing', progress: 0.75, etaSec: 150 });
    expect(availabilityLabel(a)).toBe('Getting ready');
  });
  it('PARTIALLY_AVAILABLE(4): show → partial, movie → preparing', () => {
    expect(availabilityFromSeerr({ status: MediaStatus.PARTIALLY_AVAILABLE }, false, 'show').state).toBe('partial');
    expect(availabilityFromSeerr({ status: MediaStatus.PARTIALLY_AVAILABLE }, false, 'movie').state).toBe('preparing');
  });
  it('AVAILABLE(5) but not yet in Jellyfin → preparing (library scan)', () => {
    expect(availabilityFromSeerr({ status: MediaStatus.AVAILABLE })).toMatchObject({ state: 'preparing', note: 'Adding to library' });
  });
  it('matched in Jellyfin → Ready (Jellyfin is the source of truth)', () => {
    expect(availabilityFromSeerr({ status: MediaStatus.PROCESSING }, true)).toEqual({ state: 'ready' });
    expect(availabilityFromSeerr(undefined, true)).toEqual({ state: 'ready' });
    expect(availabilityLabel({ state: 'ready' })).toBe('Ready');
  });
  it('BLOCKLISTED(6) → Unavailable', () => {
    expect(availabilityFromSeerr({ status: MediaStatus.BLOCKLISTED })).toMatchObject({ state: 'unavailable', note: 'Blocklisted' });
  });
  it('failed request → On demand with note', () => {
    expect(availabilityFromSeerr({ status: MediaStatus.UNKNOWN, requests: [{ status: RequestStatus.FAILED }] })).toMatchObject({ state: 'ondemand', note: 'Last attempt failed' });
  });
  it('one set of words: nothing else ever answers "can I watch this now?"', () => {
    const all = (['ready', 'partial', 'ondemand', 'preparing', 'requested', 'unavailable'] as const).map((state) => availabilityLabel({ state, progress: 0.4, etaSec: 60 }));
    expect(all).toEqual(['Ready', 'Partly ready', 'On demand', 'Getting ready', 'Requested', 'Unavailable']);
  });
  it('isPlayable only for ready/partial', () => {
    expect(isPlayable({ state: 'ready' })).toBe(true);
    expect(isPlayable({ state: 'partial' })).toBe(true);
    expect(isPlayable({ state: 'preparing' })).toBe(false);
  });
  it('timeLeft parsing', () => {
    expect(parseTimeLeft('01:02:03')).toBe(3723);
    expect(parseTimeLeft('02:30')).toBe(150);
    expect(parseTimeLeft('5m')).toBe(300);
    expect(parseTimeLeft(undefined)).toBeUndefined();
  });
  it('download progress aggregates multiple items', () => {
    expect(downloadProgress([{ size: 100, sizeLeft: 50 }, { size: 100, sizeLeft: 0 }])!.progress).toBe(0.75);
    expect(downloadProgress([])).toBeUndefined();
  });
});

describe('poll status → prepare pipeline step', () => {
  it('maps each phase', () => {
    expect(prepareEventFrom({ state: 'requested' }, false).step).toBe('requested');
    expect(prepareEventFrom({ state: 'preparing', progress: 0.1 }, false).step).toBe('searching');
    expect(prepareEventFrom({ state: 'preparing', progress: 0.4 }, true).step).toBe('found');
    expect(prepareEventFrom({ state: 'preparing', progress: 0.995 }, true).step).toBe('mounted');
    expect(prepareEventFrom({ state: 'preparing', progress: 0.99 }, true).step).toBe('mounted');
    expect(prepareEventFrom({ state: 'preparing', note: 'Adding to library', progress: 0.95 }, false).step).toBe('library');
    expect(prepareEventFrom({ state: 'ready' }, false)).toMatchObject({ step: 'ready', progress: 1 });
    expect(prepareEventFrom({ state: 'unavailable', note: 'Declined' }, false)).toMatchObject({ step: 'failed', message: 'Declined' });
  });
  it('progress is monotonic across the usual sequence', () => {
    const seq = [
      prepareEventFrom({ state: 'requested' }, false),
      prepareEventFrom({ state: 'preparing', progress: 0.1 }, false),
      prepareEventFrom({ state: 'preparing', progress: 0.3 }, true),
      prepareEventFrom({ state: 'preparing', progress: 0.99 }, true),
      prepareEventFrom({ state: 'preparing', progress: 0.95, note: 'Adding to library' }, true),
      prepareEventFrom({ state: 'ready' }, true),
    ].map((e) => e.progress);
    expect([...seq].sort((a, b) => a - b)).toEqual(seq);
  });
});
