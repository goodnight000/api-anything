/**
 * The thread a program runs in (`program.ts`): QuickJS, a JavaScript engine of its own compiled to
 * WebAssembly, so the program has no Node, no files and no network. It can do three things, each a message
 * to the parent: read an operation, log a line, and end.
 */
import { parentPort, workerData } from "node:worker_threads";
import { newQuickJSWASMModuleFromVariant, type QuickJSDeferredPromise } from "quickjs-emscripten-core";

export interface ProgramStart {
  code: string;
  /** what the program reads as `input`, as JSON text */
  input: string;
  /** computing time in all, waiting for reads not counted */
  cpuMs: number;
  memoryBytes: number;
}
/** To the parent. `args` and `value` are JSON text. */
export type FromProgram =
  | { read: number; site: string; op: string; args: string }
  | { log: string }
  | { done: true; value?: string }
  | { done: true; error: string };
/** To the program: a read's answer as JSON text (`program.ts` `Answer`), or why there is none. */
export type ToProgram = { read: number; answer: string } | { read: number; error: string };

/**
 * What a program finds: `api`, `each`, `all`, `input` and `console.log`. An answer's paging is on its list as
 * properties JSON leaves out, so a list stays a plain list to everything else.
 */
const PRELUDE = `(() => {
  const read = globalThis.__read, log = globalThis.__log, { parse } = JSON;
  delete globalThis.__read; delete globalThis.__log;
  const text = (v) => (typeof v === "string" ? v : JSON.stringify(v) ?? String(v));
  const ask = async (site, op, args) => {
    const got = parse(await read(site, op, JSON.stringify(args ?? {})));
    const { data, ...page } = got;
    if (data && typeof data === "object")
      for (const [k, value] of Object.entries(page)) if (!(k in data)) Object.defineProperty(data, k, { value });
    return data;
  };
  const operation = (site, op) => Object.assign((args) => ask(site, op, args), { site, op });
  const named = (make) => new Proxy({}, { get: (_, name) => (typeof name === "string" && name !== "then" ? make(name) : undefined) });
  const api = named((site) => named((op) => operation(site, op)));
  const each = async (values, fn) =>
    Promise.all([...values].map(async (value, i) => {
      try { return { value, data: await fn(value, i) }; } catch (e) { return { value, error: String(e?.message ?? e) }; }
    }));
  const all = async (operation, args = {}, maxPages = 20) => {
    const items = [], asked = new Set();
    let last;
    for (let page = 0, next = {}; page < maxPages; page++) {
      const got = await operation({ ...args, ...next });
      if (!Array.isArray(got)) throw new Error("all() follows an operation that answers a list, page by page");
      // a site that ignores the page asked for answers the first one again, and says nothing of more
      const same = text(got);
      if (same === last && got.hasMore !== true) return items;
      last = same;
      items.push(...got);
      const cursor = text(got.nextPage);
      if (!got.length || got.nextPage === undefined || got.hasMore === false || asked.has(cursor)) return items;
      asked.add(cursor);
      next = { [got.pageParam]: got.nextPage };
    }
    Object.defineProperty(items, "hasMore", { value: true });
    return items;
  };
  Object.assign(globalThis, { api, each, all, console: { log: (...a) => log(a.map(text).join(" ")) } });
  globalThis.input = parse(globalThis.__input);
  delete globalThis.__input;
  const { stringify } = JSON;
  return (value) => stringify(value);
})();`;

const port = parentPort!;
const send = (m: FromProgram): void => {
  port.postMessage(m);
};
const { code, input, cpuMs, memoryBytes } = workerData as ProgramStart;

const engine = await newQuickJSWASMModuleFromVariant(import("@jitl/quickjs-wasmfile-release-sync"));
const runtime = engine.newRuntime();
runtime.setMemoryLimit(memoryBytes);
// deeper than any real program, and well short of what overflows the thread's own stack
runtime.setMaxStackSize(256 * 1024);
let left = cpuMs;
let entered: number | undefined;
runtime.setInterruptHandler(() => entered !== undefined && Date.now() - entered > left);
/** Runs something of the program's, its time taken from what is left. */
const timed = <T>(work: () => T): T => {
  const from = Date.now();
  entered = from;
  try {
    return work();
  } finally {
    left -= Date.now() - from;
    entered = undefined;
  }
};

const vm = runtime.newContext();
const waiting = new Map<number, QuickJSDeferredPromise>();
let reads = 0;
const give = (name: string, fn: Parameters<typeof vm.newFunction>[1]) =>
  vm.newFunction(name, fn).consume((h) => vm.setProp(vm.global, name, h));
give("__read", (site, op, args) => {
  const promise = vm.newPromise();
  const id = ++reads;
  waiting.set(id, promise);
  send({ read: id, site: vm.getString(site), op: vm.getString(op), args: vm.getString(args) });
  return promise.handle;
});
give("__log", (line) => send({ log: vm.getString(line) }));
vm.newString(input).consume((h) => vm.setProp(vm.global, "__input", h));

/** An error of the program's as one line, with the line of its own text it came from. */
function said(e: unknown): string {
  if (!e || typeof e !== "object") return `the program threw ${String(e)}`;
  const { name = "Error", message = "", stack = "" } = e as { name?: string; message?: string; stack?: string };
  if (name === "InternalError" && message === "interrupted")
    return `the program computed for more than ${cpuMs / 1000} s: look for a loop that does not end`;
  if (name === "InternalError" && message === "out of memory")
    return "the program ran out of memory: keep only the fields it needs from each answer";
  const at = /program\.js:(\d+)/.exec(stack)?.[1];
  // the first line is the wrapper's
  return `${name === "Error" ? "" : `${name}: `}${message}${at && Number(at) > 1 ? ` (line ${Number(at) - 1})` : ""}`;
}

let ended = false;
const end = (m: FromProgram) => {
  if (ended) return;
  ended = true;
  send(m);
};
/** Runs what is ready; a program that then waits for no read will never end by itself. */
const settle = () => {
  const r = timed(() => runtime.executePendingJobs());
  if (r.error) return end({ done: true, error: said(r.error.consume((h) => vm.dump(h))) });
  const state = vm.getPromiseState(main);
  if (state.type === "fulfilled") {
    const out = timed(() => vm.callFunction(written, vm.undefined, state.value));
    if (out.error) return end({ done: true, error: said(out.error.consume((h) => vm.dump(h))) });
    return end({ done: true, ...(vm.typeof(out.value) === "string" ? { value: vm.getString(out.value) } : {}) });
  }
  if (state.type === "rejected") return end({ done: true, error: said(vm.dump(state.error)) });
  if (!waiting.size) end({ done: true, error: "the program waits for something that never happens" });
};

/** Writes the result as JSON, with the engine's own JSON whatever the program made of its copy. */
const written = vm.unwrapResult(vm.evalCode(PRELUDE, "prelude.js"));
const started = timed(() => vm.evalCode(`(async () => {\n${code}\n})()`, "program.js"));
if (started.error) end({ done: true, error: said(started.error.consume((h) => vm.dump(h))) });
const main = started.error ? vm.undefined : started.value;
if (!started.error) settle();

port.on("message", (m: ToProgram) => {
  const promise = waiting.get(m.read);
  if (!promise || ended) return;
  waiting.delete(m.read);
  if ("answer" in m) vm.newString(m.answer).consume((h) => promise.resolve(h));
  else vm.newError(m.error).consume((h) => promise.reject(h));
  settle();
});
