import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { CSS_PROPS, registerCssProps } from '../../web/src/app/cssProps';

const dir = new URL('../../web/src/', import.meta.url);
const css = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.css')).map((f) => ({ f, text: readFileSync(new URL(f, dir), 'utf8') }));

test('no stylesheet uses @property: Chromium 85 (Samsung TVs) crashes on it', () => {
  expect(css.length).toBeGreaterThan(20);
  expect(css.filter((c) => /@property\s/.test(c.text)).map((c) => c.f)).toEqual([]);
});

test('every declared property is used, and declaring one twice or without support is harmless', () => {
  for (const p of CSS_PROPS) expect(css.some((c) => c.text.includes(`var(${p.name}`)), p.name).toBe(true);
  const seen: string[] = [];
  registerCssProps({ registerProperty: (d) => { if (seen.includes(d.name)) throw new Error('twice'); seen.push(d.name); } });
  expect(seen).toEqual(CSS_PROPS.map((p) => p.name));
  expect(() => registerCssProps(undefined)).not.toThrow();
  expect(() => registerCssProps({})).not.toThrow();
});
