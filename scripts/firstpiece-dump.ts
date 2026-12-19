// Writes what the BFF serves for one jump piece both ways, for a browser MSE test (local probe page):
//  init.mp4 = Jellyfin's init as the player gets it (audio stripped, edits dropped)
//  jf.mp4   = Jellyfin's piece through the streaming rewrite (the normal path)
//  side.mp4 = the piece cut from the wrapper's side file (the fast path), plus side.json = the chunk sizes as they went out
// usage: tsx scripts/firstpiece-dump.ts <job dir> <N> <input path> <out dir>
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { audioIdsOfInit, dropEdits, stripAudioInit, trackEdits } from '../server/src/playback/fmp4';
import { streamPiece } from '../server/src/playback/piecestream';
import { findSide, readSidePiece } from '../server/src/playback/firstpiece';

async function main() {
  const [dir, n, input, out] = [process.argv[2], Number(process.argv[3]), process.argv[4], process.argv[5]];
  mkdirSync(out, { recursive: true });
  const job = readdirSync(dir).find((f) => f.endsWith('-1.mp4'))!.replace('-1.mp4', '');
  const init = readFileSync(join(dir, `${job}-1.mp4`));
  const edits = trackEdits(init)!;
  const vid = edits.find((e) => e.handler === 'vide')!.id;
  const audioIds = audioIdsOfInit(init)!;
  writeFileSync(join(out, 'init.mp4'), dropEdits(stripAudioInit(init)!)!);
  const raw = readFileSync(join(dir, `${job}${n}.mp4`));
  // feed in 64 KB chunks like a socket
  const rs = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < raw.length; i += 65536) c.enqueue(raw.subarray(i, i + 65536));
      c.close();
    },
  });
  const sp = await streamPiece(new Response(rs), { audioIds });
  const jf: Buffer[] = [];
  if (sp.body) for await (const b of sp.body) jf.push(b as Buffer);
  else throw new Error('jf piece not streamable');
  writeFileSync(join(out, 'jf.mp4'), Buffer.concat(jf));
  const side = await findSide(join(dir, 'evsiu-first'), n, input, 0);
  if (!side) throw new Error('no side');
  const parts: Buffer[] = [];
  for await (const x of readSidePiece(side, new AbortController().signal, { trackId: vid })) parts.push(x);
  writeFileSync(join(out, 'side.mp4'), Buffer.concat(parts));
  writeFileSync(join(out, 'side.json'), JSON.stringify(parts.map((p) => p.length)));
  console.log('init', vid, [...audioIds], 'jf', Buffer.concat(jf).length, 'side', Buffer.concat(parts).length, 'chunks', parts.length);
}
main().catch((e) => { console.error(e); process.exit(1); });
