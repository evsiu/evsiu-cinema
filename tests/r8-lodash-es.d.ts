// lodash-es ships no types and only tests/unit/ui-foundations.test.ts imports it (as the reference for web/src/vendor/lodash-lite.ts)
declare module 'lodash-es' {
  export function sortBy<T>(c: readonly T[] | Record<string, T>, f?: (v: T) => unknown): T[];
  export function filter<T>(c: readonly T[] | Record<string, T>, f: (v: T) => unknown): T[];
  export function findKey<T>(o: Record<string, T>, f: (v: T) => unknown): string | undefined;
  export function forOwn<T>(o: Record<string, T>, f: (v: T, k: string) => unknown): void;
  export function difference<T>(a: readonly T[], ...b: (readonly T[])[]): T[];
  export function throttle<A extends unknown[]>(f: (...a: A) => unknown, wait?: number, o?: { leading?: boolean; trailing?: boolean }): (...a: A) => void;
}
