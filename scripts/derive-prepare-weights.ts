// Re-derive the progress model's seed weights from the real NAS timings. Prints numbers only from finished preparations in the file; a kind
// with too few records is reported as "keep the seed". Nothing is written: you paste the printed SEED lines into shared/prepare-progress.ts.
//
// On the NAS (admin session cookie or the x-evsiu-session header of an admin profile):
//   curl -s -H "x-evsiu-session: $ADMIN_SESSION" 'http://localhost:8080/api/admin/prepare-timings?days=30&limit=500' > prepare-timings.json
//   npx tsx scripts/derive-prepare-weights.ts prepare-timings.json [--min 3]
// or without a checkout on the NAS, copy prepare-timings.json to a machine that has one. The same numbers are served live (once >= 3 finished
// preparations exist) by GET /api/prepare/weights: `from: "history"` there means the screen already uses them.
import { readFileSync } from 'node:fs';
import { deriveReport, formatReport } from '../shared/prepare-weights-report';

const args = process.argv.slice(2);
const minAt = args.indexOf('--min');
const min = minAt >= 0 ? Math.max(1, Number(args[minAt + 1]) || 3) : 3;
const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--min');
if (!file) {
  console.error('usage: npx tsx scripts/derive-prepare-weights.ts <prepare-timings.json> [--min 3]');
  process.exit(2);
}
try {
  console.log(formatReport(deriveReport(JSON.parse(readFileSync(file, 'utf8')), min), min));
} catch (e) {
  console.error(`derive-prepare-weights: ${(e as Error).message}`);
  process.exit(1);
}
