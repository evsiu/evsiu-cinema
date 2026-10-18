// Security simulation (security review 2026-10): the multi-user scenario in securitysim.ts — admin with 2FA, an
// invited guest, a kids profile, attackers on the LAN, Tailscale and the tunnel. Every step must pass; the table is
// printed (also: npx tsx scripts/securitysim.ts).
import { describe, expect, it } from 'vitest';
import { formatSimTable, runSecuritySim } from './securitysim';

describe('security simulation', () => {
  it('admin → invite → guest → kids → attacks → revocation: every step behaves', async () => {
    const rows = await runSecuritySim();
    console.log(`\n${formatSimTable(rows)}\n`);
    expect(rows.filter((r) => !r.pass)).toEqual([]);
    expect(rows.length).toBeGreaterThanOrEqual(40);
  }, 60_000);
});
