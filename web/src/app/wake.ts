// WebKit (Safari, every browser on an iPhone or iPad) can hold back a message between two ports after its connections were cut, until the next
// message is posted. React draws on such a message: with its first one held back, the app stayed on an empty page although the server had answered
// (1 Jan 2027, opened while the server restarted: about 1 start in 15 in the test WebKit). Timers still run then, so a few of them post a message
// of their own, which brings the waiting one along. Costs nothing where nothing is held back.
const AT_MS = [100, 400, 1200, 3000];

export function wakeDrawing(): void {
  if (typeof MessageChannel === 'undefined') return;
  for (const ms of AT_MS)
    setTimeout(() => {
      const c = new MessageChannel();
      c.port1.onmessage = () => c.port1.close();
      c.port2.postMessage(0);
    }, ms);
}
