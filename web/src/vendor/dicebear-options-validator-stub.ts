// Bundle diet (speed pass, 8 Dec 2026): @dicebear/core checks every option object against a 73 KB generated JSON Schema validator
// (about 6 KB gzip in the entry chunk). The only options this app ever passes are built in code (shared/avatar-styles.ts: a seed and
// fixed style choices), never user input, so the check is skipped in the web builds (aliased in vite.config.ts). Node (vitest, the BFF)
// still uses the real validator, so a bad option is still caught by the tests.
export const OptionsValidator = { validate(_data: unknown): void {} };
