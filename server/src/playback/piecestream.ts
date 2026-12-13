import { Readable } from 'node:stream';
import { FragmentRewriter } from './fmp4';

export interface StreamedPiece {
  /** the rewritten piece, flowing; absent when the layout was not understood before anything could go out */
  body?: Readable;
  /** then: everything read so far plus the rest, for the buffered path */
  raw?: Buffer;
  rw: FragmentRewriter;
}

/**
 * Start sending a Jellyfin fMP4 piece through a FragmentRewriter. Input is held until the first moof+mdat pair has been
 * rewritten; if the layout is not understood by then, the whole piece is read and handed back for the buffered path, so
 * nothing changes for a layout the streaming edit does not know. After that the bytes flow as they come. A layout that
 * turns odd half-way, or an upstream that ends inside a box, errors the stream (the player retries the piece).
 */
export async function streamPiece(upstream: Response, opts: ConstructorParameters<typeof FragmentRewriter>[0]): Promise<StreamedPiece> {
  const rw = new FragmentRewriter(opts);
  const reader = (upstream.body as ReadableStream<Uint8Array>).getReader();
  const held: Buffer[] = [];
  const pending: Buffer[] = [];
  const rest = async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      held.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { raw: Buffer.concat(held), rw: new FragmentRewriter(opts) };
    const c = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    held.push(c);
    const o = rw.push(c);
    if (!o) {
      await rest();
      return { raw: Buffer.concat(held), rw: new FragmentRewriter(opts) };
    }
    pending.push(...o);
    if (rw.fragments > 0) break;
  }
  held.length = 0;
  const body = Readable.from(
    (async function* () {
      let finished = false;
      try {
        if (pending.length) yield Buffer.concat(pending.splice(0));
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const o = rw.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
          if (!o) throw Object.assign(new Error('piece layout changed half-way'), { code: 'PIECE_LAYOUT' });
          if (o.length) yield o.length === 1 ? o[0] : Buffer.concat(o);
        }
        if (!rw.end()) throw new Error('piece ended inside a box');
        finished = true;
      } finally {
        // the player went away (a jump) or the edit failed: stop pulling the piece from Jellyfin
        if (!finished) void reader.cancel().catch(() => {});
      }
    })(),
    { objectMode: false },
  );
  return { body, rw };
}
