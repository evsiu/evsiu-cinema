// What a page meets in an LG TV's web engine, put on a desktop Chromium. The TV draws the video itself, behind the page, so on an LG:
//   - requestVideoFrameCallback exists and never calls back (LG developer forum 9885), and the frame counters stay at 0
//   - the decoded-sound counter stays at 0 on some models (WebMediaPlayerNeva in LG's open-source engine answers 0)
//   - drawing the <video> to a canvas gives black
//   - Web Audio can't take a media element's sound (LG's sound guide: createMediaElementSource is not supported)
//   - ONE media element plays at a time: a second one that starts takes the decoder, the first one stops (LG FAQ)
//   - the media buffers hold 50 MB of picture and 4 MB of sound (--mse-video-buffer-size-limit / --mse-audio-buffer-size-limit)
// `window.__lg` keeps what the page did that a TV would not forgive. Used by e2e/play.webos.spec.ts.
import type { Page } from '@playwright/test';

/** an LG C6 (webOS 26, Chromium 132) as it introduces itself */
export const LG_UA_26 = 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.6834.207 Safari/537.36 WebAppManager';

export interface LgLog {
  /** a second element started while another one was playing */
  stolen: string[];
  /** createMediaElementSource() calls */
  webAudio: number;
  /** the most media elements that wanted to play at the same moment */
  most: number;
  /** SourceBuffer appends refused because the TV's buffer was full */
  full: { video: number; audio: number };
}

export async function lgEngine(page: Page, o: { videoMb?: number; audioMb?: number } = {}): Promise<void> {
  await page.addInitScript((lim: { video: number; audio: number }) => {
    const log: LgLog = { stolen: [], webAudio: 0, most: 0, full: { video: 0, audio: 0 } };
    (window as unknown as { __lg: LgLog }).__lg = log;
    const V = HTMLVideoElement.prototype as unknown as Record<string, unknown>;
    let id = 0;
    V.requestVideoFrameCallback = () => ++id;
    V.cancelVideoFrameCallback = () => undefined;
    const zero = (proto: object, k: string) => Object.defineProperty(proto, k, { configurable: true, get: () => 0 });
    for (const k of ['webkitDecodedFrameCount', 'webkitDroppedFrameCount']) zero(HTMLVideoElement.prototype, k);
    for (const k of ['webkitAudioDecodedByteCount', 'webkitVideoDecodedByteCount']) zero(HTMLMediaElement.prototype, k);
    V.getVideoPlaybackQuality = () => ({ creationTime: performance.now(), totalVideoFrames: 0, droppedVideoFrames: 0, corruptedVideoFrames: 0 });

    const draw = CanvasRenderingContext2D.prototype.drawImage as (...a: unknown[]) => void;
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...a: unknown[]) {
      if (a[0] instanceof HTMLVideoElement) {
        this.save();
        this.fillStyle = '#000';
        this.fillRect(0, 0, this.canvas.width, this.canvas.height);
        this.restore();
        return;
      }
      draw.apply(this, a);
    } as typeof CanvasRenderingContext2D.prototype.drawImage;

    AudioContext.prototype.createMediaElementSource = () => {
      log.webAudio++;
      throw new DOMException('not supported on this TV', 'NotSupportedError');
    };

    // the one decoder: the element that asked last has it
    const name = (m: HTMLMediaElement) => m.dataset.testid ?? m.className ?? m.tagName;
    const playing = new Set<HTMLMediaElement>();
    const real = HTMLMediaElement.prototype.play;
    const take = (m: HTMLMediaElement) => {
      for (const x of [...playing]) {
        if (x === m) continue;
        if (x.paused || x.ended || !(x.currentSrc || x.src)) {
          playing.delete(x);
          continue;
        }
        log.stolen.push(`${name(m)} stopped ${name(x)}`);
        playing.delete(x);
        x.pause();
      }
      playing.add(m);
      log.most = Math.max(log.most, playing.size);
    };
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      take(this);
      return real.call(this);
    };
    document.addEventListener('play', (e) => take(e.target as HTMLMediaElement), true);

    // the TV's media buffers
    const add = MediaSource.prototype.addSourceBuffer;
    MediaSource.prototype.addSourceBuffer = function (this: MediaSource, type: string) {
      const sb = add.call(this, type);
      const kind = type.startsWith('audio') ? 'audio' : 'video';
      const pieces: { end: number; bytes: number }[] = [];
      const append = sb.appendBuffer.bind(sb);
      const remove = sb.remove.bind(sb);
      sb.appendBuffer = (data: BufferSource) => {
        if (pieces.reduce((n, x) => n + x.bytes, 0) + data.byteLength > lim[kind]) {
          log.full[kind]++;
          throw new DOMException('The SourceBuffer is full', 'QuotaExceededError');
        }
        append(data);
        sb.addEventListener('updateend', () => pieces.push({ end: sb.buffered.length ? sb.buffered.end(sb.buffered.length - 1) : 0, bytes: data.byteLength }), { once: true });
      };
      sb.remove = (a: number, b: number) => {
        for (let i = pieces.length - 1; i >= 0; i--) if (pieces[i]!.end > a && pieces[i]!.end <= b + 0.5) pieces.splice(i, 1);
        remove(a, b);
      };
      return sb;
    };
  }, { video: (o.videoMb ?? 50) * 1024 * 1024, audio: (o.audioMb ?? 4) * 1024 * 1024 });
}

export const lgLog = (page: Page): Promise<LgLog> => page.evaluate(() => (window as unknown as { __lg: LgLog }).__lg);
