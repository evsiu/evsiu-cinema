// The TV code on the phone (watch party): a code typed beside the one the QR link filled in replaces it (26 Dec 2026)
import { describe, expect, it } from 'vitest';
import { typedCode } from '../../web/src/party/typedCode';

describe('typedCode', () => {
  it('a new code beside a full one replaces it, on either side', () => {
    expect(typedCode('QYJKSN', 'QYJKSNZZZZZZ')).toBe('ZZZZZZ');
    expect(typedCode('QYJKSN', 'ZZZZZZQYJKSN')).toBe('ZZZZZZ');
  });
  it('typed letter by letter after a full one, too', () => {
    let v = 'QYJKSN';
    for (const l of 'abcdef') v = typedCode(v, v + l);
    expect(v).toBe('ABCDEF');
  });
  it('an ordinary code: letters only, capitals, deleting works', () => {
    expect(typedCode('', 'qy')).toBe('QY');
    expect(typedCode('', 'qyj-ksn 1')).toBe('QYJKSN');
    expect(typedCode('QYJKSN', 'QYJKS')).toBe('QYJKS');
    expect(typedCode('QYJKSN', '')).toBe('');
  });
});
