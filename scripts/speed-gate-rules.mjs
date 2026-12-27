// What counts as slower (scripts/speed-gate.mjs). Times wobble from run to run, so a time must be worse by a share AND by an amount a person can
// notice, in the middle run and in the best run alike; requests and KB hardly
// wobble, so less is let through.
export const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** share and amount by which each reading may be worse */
export const LIMITS = {
  seen: { share: 0.15, amount: 40, unit: 'ms', label: 'time to the page' },
  settled: { share: 0.15, amount: 60, unit: 'ms', label: 'time until it has settled' },
  work: { share: 0.15, amount: 500, unit: 'ms', label: 'work for the device' },
  requests: { share: 0.1, amount: 20, unit: '', label: 'requests' },
  kb: { share: 0.1, amount: 300, unit: 'KB', label: 'download' },
};

/** work, requests and KB are judged over the whole walk: a picture that arrives a moment later is counted with the next press */
const WHOLE = ['work', 'requests', 'kb'];
export const WHOLE_WALK = 'everything together';

/** @param {Record<string, any[]>} base @param {Record<string, any[]>} head */
export function compare(base, head) {
  const out = [];
  for (const [step, rows] of Object.entries(head)) {
    const was = (base[step] ?? []).filter((r) => !r.fail);
    const now = rows.filter((r) => !r.fail);
    if (!was.length) continue; // new here, or it never worked: nothing to compare with
    if (now.length * 2 < rows.length) {
      out.push({ step, what: 'the press itself', before: 'working', after: `not working (${rows.find((r) => r.fail)?.fail})` });
      continue;
    }
    for (const [k, l] of Object.entries(LIMITS)) {
      if (WHOLE.includes(k) !== (step === WHOLE_WALK)) continue;
      const a = was.map((r) => r[k]);
      const b = now.map((r) => r[k]);
      const worse = (x, y) => y > x * (1 + l.share) && y - x > l.amount;
      if (worse(median(a), median(b)) && worse(Math.min(...a), Math.min(...b))) out.push({ step, what: l.label, before: `${Math.round(median(a))} ${l.unit}`.trim(), after: `${Math.round(median(b))} ${l.unit}`.trim() });
    }
  }
  return out;
}
