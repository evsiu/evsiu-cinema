// Bundle diet: @dicebear/core validates every style definition against its JSON Schema with a 230 KB generated validator (about 25 KB gzip
// in the entry chunk). The only definitions this app ever loads are the first-party files of @dicebear/styles (shared/avatar-styles.ts),
// which DiceBear validates when it publishes them, so the check is skipped in the web builds (aliased in vite.config.ts). Node (vitest,
// the BFF) still uses the real validator. Options are still validated.
export const StyleValidator = { validate(_data: unknown): void {} };
