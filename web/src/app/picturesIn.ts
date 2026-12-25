// Runs something once the pictures on screen have arrived, so that it never competes with them for the line.
const FIRST_MS = 400;
const EVERY_MS = 250;
/** a picture that never comes must not hold it back for good */
const LONGEST_MS = 4000;

const onScreen = (i: HTMLImageElement): boolean => {
  const r = i.getBoundingClientRect();
  return r.width > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
};

/** Returns the way to call it off (the page closed first). */
export function whenPicturesIn(run: () => void): () => void {
  const until = Date.now() + LONGEST_MS;
  let timer = setTimeout(function look() {
    if (Date.now() < until && Array.from(document.images).some((i) => !i.complete && onScreen(i))) timer = setTimeout(look, EVERY_MS);
    else run();
  }, FIRST_MS);
  return () => clearTimeout(timer);
}
