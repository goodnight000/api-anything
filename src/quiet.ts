/** Run `fn` with Node's warnings that contain `text` dropped, and every other one passed on. */
export function without<T>(text: string, fn: () => T): T {
  const emit = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const said = typeof warning === "string" ? warning : warning?.message;
    if (!said?.includes(text)) Reflect.apply(emit, process, [warning, ...rest]);
  }) as typeof process.emitWarning;
  try {
    return fn();
  } finally {
    process.emitWarning = emit;
  }
}
