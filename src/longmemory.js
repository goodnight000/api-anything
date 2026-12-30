// Plain `node` resolves this test import to `.js`; tsx resolves it to `longmemory.ts` itself.
// Re-export the TypeScript source so both loaders run the same implementation.
export * from "./longmemory.ts";
