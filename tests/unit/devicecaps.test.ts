import { describe, expect, it } from 'vitest';
import { logDeviceCaps } from '../../server/src/playback/devicecaps';

describe('logDeviceCaps', () => {
  it('logs an app report once per distinct content, never a browser', () => {
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    const zidoo = { cls: 'generic', hdr: { dv: false }, native: { manufacturer: 'ZIDOO', model: 'Z9X 8K', deviceClass: 'zidoo' } };
    expect(logDeviceCaps(zidoo, log)).toBe(true);
    expect(logDeviceCaps({ ...zidoo }, log)).toBe(false);
    expect(logDeviceCaps({ ...zidoo, hdr: { dv: true } }, log)).toBe(true);
    expect(logDeviceCaps({ cls: 'chromium', hdr: {} }, log)).toBe(false);
    expect(logDeviceCaps(undefined, log)).toBe(false);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^\[device-caps\] \{.*"model":"Z9X 8K"/);
  });
});
