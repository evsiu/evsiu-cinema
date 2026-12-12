// Deleting a DVR recording deletes it (12 Dec 2026): three November recordings "deleted" on 9 Dec were still on the NAS and in the app.
// Any failure other than "not in the library" is reported, never turned into a silent success, and the item is read back afterwards.
import { describe, expect, it } from 'vitest';
import { SwrCache } from '../../shared/swr';
import { LiveTvService } from '../../server/src/live/livetv';

const ID = 'bf700dafbbcea4b4b7433bd6826a894f';
const s = { token: 't', userId: 'u1' };

function service(o: { deleteStatus?: number; stays?: boolean }) {
  const calls: string[] = [];
  let present = true;
  const jf = {
    item: async () => {
      if (!present) throw Object.assign(new Error('404'), { response: { status: 404 } });
      return { Id: ID };
    },
    deleteItem: async () => {
      calls.push('deleteItem');
      if (o.deleteStatus) throw Object.assign(new Error(`HTTP ${o.deleteStatus}`), { response: { status: o.deleteStatus } });
      if (!o.stays) present = false;
    },
    liveTv: () => ({
      cancelTimer: async () => undefined,
      deleteRecording: async () => {
        calls.push('liveTv.deleteRecording');
        present = false;
      },
    }),
  };
  return { svc: new LiveTvService(jf as never, new SwrCache()), calls };
}

describe('deleteRecording', () => {
  it('deletes the item (and its file) through the library and checks it is gone', async () => {
    const { svc, calls } = service({});
    await svc.deleteRecording(s, `jf-${ID}`);
    expect(calls).toEqual(['deleteItem']);
  });
  it('a library refusal (403/500) is an error, not a silent fallback that leaves the file', async () => {
    const { svc, calls } = service({ deleteStatus: 403 });
    await expect(svc.deleteRecording(s, `jf-${ID}`)).rejects.toThrow(/couldn’t be deleted/);
    expect(calls).toEqual(['deleteItem']);
  });
  it('not in the library (404): the Live TV delete is used', async () => {
    const { svc, calls } = service({ deleteStatus: 404 });
    await svc.deleteRecording(s, `jf-${ID}`);
    expect(calls).toEqual(['deleteItem', 'liveTv.deleteRecording']);
  });
  it('still listed after the delete: an error', async () => {
    const { svc } = service({ stays: true });
    await expect(svc.deleteRecording(s, `jf-${ID}`)).rejects.toThrow(/still there/);
  });
});
