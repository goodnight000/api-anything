/**
 * Optional LongMemory provider. Nothing loads until `createLongMemory` is called, so the default
 * api-anything path stays independent of the optional `longmemory` dependency.
 *
 * Runtime: Node.js >= 20 and the official npm package `longmemory@2.1.6` (`npm install longmemory`;
 * it is already an optional dependency here). The in-memory store needs no service. The sqlite store
 * uses LongMemory's native better-sqlite3 binding, which must be built for the running Node.js version.
 */
export interface LongMemoryOptions {
  store?: "sqlite";
  db_path?: string;
  tenant_id?: string;
  user_id?: string;
}

export interface LongMemoryProvider {
  ingest(input: { user_id: string; text: string }): Promise<unknown>;
  recall(input: { text: string; mode?: "strict" }): Promise<unknown>;
  close(): Promise<void>;
}

/** Open LongMemory behind the optional import; without options it keeps everything in memory. */
export async function createLongMemory(options?: LongMemoryOptions): Promise<LongMemoryProvider> {
  const { createMemory } = await import("longmemory");
  const memory = options ? await createMemory(options) : await createMemory();
  return {
    ingest: (input) => memory.ingest(input),
    recall: (input) => memory.recall(input),
    close: () => memory.close(),
  };
}
