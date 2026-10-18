// Security simulation, standalone: npx tsx scripts/securitysim.ts [--json out.json]
// The scenario lives in tests/contract/securitysim.ts (also run by vitest: tests/contract/security-sim.test.ts).
import { writeFileSync } from 'node:fs';
import { formatSimTable, runSecuritySim } from '../tests/contract/securitysim';

process.env.NODE_ENV = 'test';
const rows = await runSecuritySim();
console.log(formatSimTable(rows));
const i = process.argv.indexOf('--json');
if (i > 0 && process.argv[i + 1]) writeFileSync(process.argv[i + 1], JSON.stringify(rows, null, 2));
process.exit(rows.every((r) => r.pass) ? 0 : 1);
