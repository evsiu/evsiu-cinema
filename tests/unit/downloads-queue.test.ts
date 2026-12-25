import { describe, expect, it, vi } from 'vitest';
import { OutOfSpaceError, type DownloadEngine } from '../../web/src/downloads/engine';
import { DownloadQueue, queueKey, type QueueItem } from '../../web/src/downloads/queue';
import type { PrepareEvent } from '../../shared/types';

const ep = (n: number, o: Partial<QueueItem> = {}): QueueItem => ({ key: queueKey('t', `e${n}`), title: { id: 't', title: 'Show', kind: 'show', availability: { state: 'partial' } as never }, episodeId: `e${n}`, label: `S1 E${n}`, quality: 'standard', ...o });
const tick = () => new Promise((r) => setTimeout(r, 0));

function make(start: (o: { episodeId?: string }, signal: AbortSignal) => Promise<unknown>, list: QueueItem[] = []) {
  const box = { list };
  const rows: unknown[] = [];
  const engine = { list: async () => rows, autoResume: vi.fn(async () => {}), remove: vi.fn(async () => {}), start: vi.fn(start) };
  const say = new Map<string, (e: PrepareEvent) => void>();
  const source = {
    prepare: vi.fn((_t: unknown, on: (e: PrepareEvent) => void, o?: { episodeId?: string }) => { say.set(o!.episodeId!, on); return () => void say.delete(o!.episodeId!); }),
    cancelPrepare: vi.fn(async () => ({ kept: false, fileDeleted: false })),
  };
  const mk = () => new DownloadQueue({ engine: engine as unknown as DownloadEngine, source: source as never, store: { load: () => JSON.parse(JSON.stringify(box.list)) as QueueItem[], save: (l) => void (box.list = l) }, deviceId: 'x', deviceName: 'X', profileId: () => 'p', waitMs: [0] });
  return { q: mk(), mk, box, rows, engine, source, say };
}
const ok = async () => ({ status: 'done' });
const ready = { step: 'ready', progress: 1, message: '' } as PrepareEvent;

describe('download queue', () => {
  it('refused its turn (the page is being closed), it stops asking instead of spinning, and goes on when asked again', async () => {
    let asked = 0;
    let closing = true;
    const saved: string[] = [];
    const box = [ep(1), ep(2)];
    const q = new DownloadQueue({
      engine: { autoResume: async () => undefined, list: async () => [], start: async (o: { episodeId?: string }) => (saved.push(o.episodeId!), { status: 'done' }) } as unknown as DownloadEngine,
      source: {} as never,
      store: { load: () => [...box], save: (l) => void box.splice(0, box.length, ...l) },
      deviceId: 'd', deviceName: 'D',
      exclusive: async (f) => {
        // with the fault this never ended: give up by letting it through after a while
        if (++asked > 50) closing = false;
        if (closing) throw Object.assign(new Error('The document is not fully active'), { name: 'InvalidStateError' });
        await f();
      },
    });
    await q.pump();
    expect(asked).toBe(1);
    expect(saved).toEqual([]);
    closing = false;
    await q.pump();
    expect(saved).toEqual(['e1', 'e2']);
  });

  it('saves a season one episode at a time, in order', async () => {
    let live = 0;
    let most = 0;
    const m = make(async () => { most = Math.max(most, ++live); await tick(); live--; return { status: 'done' }; });
    expect((await m.q.add([ep(1), ep(2), ep(3)])).map((o) => o.kind)).toEqual(['done', 'done', 'done']);
    expect(m.engine.start.mock.calls.map((c) => c[0].episodeId)).toEqual(['e1', 'e2', 'e3']);
    expect(most).toBe(1);
    expect(m.box.list).toEqual([]);
  });
  it('fetches the next one on the server while the current one is saved', async () => {
    let done = () => {};
    const m = make((o) => (o.episodeId === 'e1' ? new Promise((r) => (done = () => r({ status: 'done' }))) : ok()));
    const all = m.q.add([ep(1), ep(2, { fetch: true })]);
    await vi.waitFor(() => expect(m.say.has('e2')).toBe(true));
    expect(m.q.phases().get('t|e2')).toBe('preparing');
    m.say.get('e2')!(ready);
    done();
    expect((await all).map((o) => o.kind)).toEqual(['done', 'done']);
  });
  it('a season closed half-way goes on after a restart', async () => {
    const m = make(ok, [ep(2), ep(3)]);
    await m.mk().pump();
    expect(m.engine.autoResume).toHaveBeenCalled(); // the cut-off copy first
    expect(m.engine.start.mock.calls.map((c) => c[0].episodeId)).toEqual(['e2', 'e3']);
  });
  it('one that already has a copy here is not started twice', async () => {
    const m = make(ok, [ep(1)]);
    m.rows.push({ rec: { id: 'd', titleId: 't', episodeId: 'e1' }, status: 'paused' });
    await m.q.pump();
    expect(m.engine.start).not.toHaveBeenCalled();
    expect(m.box.list).toEqual([]);
  });
  it('cancel stops the one being saved AND everything that was still waiting', async () => {
    const m = make((_o, s) => new Promise((_r, rej) => s.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' })))));
    const all = m.q.add([ep(1), ep(2), ep(3)]);
    await vi.waitFor(() => expect(m.engine.start).toHaveBeenCalled());
    await m.q.cancel(['t|e1', 't|e2', 't|e3']);
    expect((await all).map((o) => o.kind)).toEqual(['cancelled', 'cancelled', 'cancelled']);
    await tick();
    expect(m.engine.start).toHaveBeenCalledTimes(1);
  });
  it('cancel while the server still fetches it calls that fetch off', async () => {
    const m = make(ok);
    const all = m.q.add([ep(1, { fetch: true })]);
    await vi.waitFor(() => expect(m.say.has('e1')).toBe(true));
    await m.q.cancel(['t|e1']);
    expect((await all)[0]!.kind).toBe('cancelled');
    expect(m.source.cancelPrepare).toHaveBeenCalledWith(expect.objectContaining({ id: 't' }), { episodeId: 'e1' });
    expect(m.engine.start).not.toHaveBeenCalled();
  });
  it('cancelled in another tab: it stops here too', async () => {
    const m = make((_o, s) => new Promise((_r, rej) => s.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' })))));
    const all = m.q.add([ep(1)]);
    await vi.waitFor(() => expect(m.engine.start).toHaveBeenCalled());
    m.box.list = [];
    m.q.changed();
    await all;
    expect((m.engine.start.mock.calls[0]![1] as AbortSignal).aborted).toBe(true);
  });
  it('no connection: the same episode is tried again, the season is not lost', async () => {
    let n = 0;
    const m = make(async () => { if (++n < 3) throw new TypeError('Failed to fetch'); return { status: 'done' }; });
    expect((await m.q.add([ep(1), ep(2)])).map((o) => o.kind)).toEqual(['done', 'done']);
    expect(m.engine.start.mock.calls.map((c) => c[0].episodeId)).toEqual(['e1', 'e1', 'e1', 'e2']);
  });
  it('one bad episode does not stop the rest; a full device does', async () => {
    const bad = make(async (o) => { if (o.episodeId === 'e1') throw new Error('no copy'); return { status: 'done' }; });
    expect((await bad.q.add([ep(1), ep(2)])).map((o) => o.kind)).toEqual(['failed', 'done']);
    const full = make(async () => { throw new OutOfSpaceError(); });
    expect((await full.q.add([ep(1), ep(2)]))[0]).toMatchObject({ kind: 'failed', space: true });
    expect(full.engine.start).toHaveBeenCalledTimes(1);
    expect(full.box.list).toEqual([]);
  });
  it('another profile’s waiting downloads stay for them', async () => {
    const m = make(ok, [ep(1, { profile: 'someone else' }), ep(2, { profile: 'p' })]);
    await m.q.pump();
    expect(m.engine.start.mock.calls.map((c) => c[0].episodeId)).toEqual(['e2']);
    expect(m.box.list.map((i) => i.key)).toEqual(['t|e1']);
  });
});
