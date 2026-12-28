// Safari (every browser on an iPhone or iPad, too) finishes a picture nobody shows any more: taking away its address or the element does not stop the
// download, as it does in every other engine (measured 28 Dec 2026 with WebKit). Only stopping a whole document does. So there, pictures load
// in a small hidden frame of their own, which can be stopped without touching anything the app itself asked for. A picture the frame has loaded
// (or is loading) is the same one for the page: it is fetched once and shows at once.
type Load = { url: string; wanted: boolean; go: () => void; off: () => void };
type Line = { frame?: HTMLIFrameElement; loads: Set<Load> };
/** the title's backdrop has its own frame: the page that opens on Play shows it too, so it must not lose what has already arrived */
const lines: Record<'backdrop' | 'rest', Line> = { backdrop: { loads: new Set() }, rest: { loads: new Set() } };
let held = false;

/** only WebKit has this old call left; it is the engine that matters here, whatever the device or browser is called */
const needed = (): boolean => typeof window !== 'undefined' && 'webkitConvertPointFromNodeToPage' in window;

function pictureIn(line: Line): HTMLImageElement {
  if (!line.frame?.contentWindow) {
    const f = (line.frame = document.createElement('iframe'));
    f.hidden = true;
    f.tabIndex = -1;
    f.setAttribute('aria-hidden', 'true');
    document.body.append(f);
  }
  return new (line.frame.contentWindow as unknown as { Image: new () => HTMLImageElement }).Image();
}

/** Loads a picture so that it can be stopped, where leaving it is not enough. Answers undefined where it is (load it as usual), else the call that
 *  says nobody waits for it any more: it goes on until the line is needed (`stopApart`). */
export function loadApart(url: string, { backdrop, first }: { backdrop?: boolean; /** before the others */ first?: boolean }, ok: () => void, failed: () => void): (() => void) | undefined {
  if (!needed()) return undefined;
  const line = lines[backdrop ? 'backdrop' : 'rest'];
  let im: HTMLImageElement | undefined;
  const load: Load = {
    url,
    wanted: true,
    go: () => {
      im = pictureIn(line);
      const end = (then: () => void) => () => {
        line.loads.delete(load);
        load.off();
        if (load.wanted) then();
        setTimeout(() => void im, 2000); // (kept until the page's own copy is up: then the engine can not have dropped it in between)
      };
      if (first) im.setAttribute('fetchpriority', 'high');
      im.onload = end(ok);
      im.onerror = end(failed);
      im.src = url;
    },
    off: () => void (im && (im.onload = im.onerror = null)),
  };
  line.loads.add(load);
  if (!held) load.go();
  return () => void (load.wanted = false);
}

function stop(line: Line, all: boolean): void {
  const now = [...line.loads];
  const wanted = new Set(now.filter((l) => l.wanted).map((l) => l.url));
  if (!now.length || (!all && now.every((l) => wanted.has(l.url)))) return;
  for (const l of now) l.off();
  line.frame?.contentWindow?.stop();
  for (const l of now) {
    if (!l.wanted) line.loads.delete(l);
    else if (!held) l.go();
  }
}
/** Stops what nobody waits for. The others in that frame start again, so this belongs right after a page change, when they have only begun */
export const stopApart = (backdrop: boolean): void => stop(lines[backdrop ? 'backdrop' : 'rest'], false);

/** Nothing loads until the answer is called: for a measurement of the line */
export function holdApart(): () => void {
  held = true;
  stop(lines.backdrop, true);
  stop(lines.rest, true);
  return () => {
    if (!held) return;
    held = false;
    for (const line of Object.values(lines)) for (const l of [...line.loads]) if (l.wanted) l.go(); else line.loads.delete(l);
  };
}
