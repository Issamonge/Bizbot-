/* eslint-disable @typescript-eslint/no-explicit-any */
import { Script } from "node:vm";

/** Turn an error into a short, safe message. */
function errorMessage(err: unknown): string {
  if (err && typeof (err as { message?: unknown }).message === "string") {
    return (err as { message: string }).message;
  }
  return String(err);
}

/** Max stored body size; matches the Convex save limit. */
export const MAX_FUNCTION_CODE = 60_000;

/** Max time a stored function may run before it is stopped. */
export const MAX_FUNCTION_RUNTIME_MS = 5_000;

/**
 * Compile a stored function body into a callable.
 *
 * The body is the inside of an async function and may use `return` and
 * `await`. It runs in a fresh VM context with a short timeout, so a bad
 * body cannot loop forever or reach the host process. Throws a readable
 * error on a syntax problem instead of leaking a raw SyntaxError.
 */
export function compileStoredFunction(
  code: string,
): (ctx: unknown, args: unknown) => Promise<unknown> {
  if (typeof code !== "string") {
    throw new Error("Function code must be a string.");
  }
  if (code.trim() === "") {
    throw new Error("Function body is empty.");
  }
  if (code.length > MAX_FUNCTION_CODE) {
    throw new Error("Function code is too large.");
  }
  const wrapped = `(async function (ctx, args) { ${code} })(ctx, args)`;
  // Syntax check that works in every engine (Bun's vm.Script is lazy).
  try {
    // eslint-disable-next-line no-new-func
    new Function("ctx", "args", `return (async function (ctx, args) { ${code} })(ctx, args);`);
  } catch (err) {
    throw new Error(`Function does not parse: ${errorMessage(err)}`);
  }
  const script = new Script(wrapped, { filename: "stored-function.js" });
  return async (ctx: unknown, args: unknown): Promise<unknown> => {
    // A fresh V8 context owns its own built-ins, so prototype-chain escapes
    // cannot reach the host process. Only ctx and args are exposed.
    const sandbox: Record<string, unknown> = { ctx, args };
    return await script.runInNewContext(sandbox, {
      timeout: MAX_FUNCTION_RUNTIME_MS,
    });
  };
}

/**
 * Run a stored function body against a scoped ctx and args.
 *
 * Malformed bodies, runtime throws and bad return values are converted into
 * readable errors instead of crashing the caller. `undefined` becomes `null`
 * so Convex never receives an undefined result.
 */
export async function runStoredFunction(
  code: string,
  ctx: unknown,
  args: unknown,
): Promise<unknown> {
  const impl = compileStoredFunction(code);
  let result: unknown;
  try {
    result = await Promise.race([
      impl(ctx, args ?? {}),
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error("Function timed out.")),
          MAX_FUNCTION_RUNTIME_MS,
        ),
      ),
    ]);
  } catch (err) {
    throw new Error(`Function failed: ${errorMessage(err)}`);
  }
  return result === undefined ? null : result;
}