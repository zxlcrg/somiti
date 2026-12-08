/**
 * Drizzle puts a failed query's parameters in the error message
 * ("Failed query: ...\nparams: <phone>,<name>,..."). Those can be members'
 * personal details, so in production they are cut from anything written to
 * the server log. The query text, error codes and stack stay.
 */

const PARAMS = /\nparams: [^\n]*/g;

export function redactParams(text: string): string {
  return text.replace(PARAMS, "\nparams: [hidden]");
}

function redactArg(arg: unknown): unknown {
  if (typeof arg === "string") return redactParams(arg);
  if (arg instanceof Error) {
    let out = redactParams(arg.stack ?? `${arg.name}: ${arg.message}`);
    const cause = arg.cause as { message?: unknown; code?: unknown } | undefined;
    if (cause && typeof cause === "object") {
      out += `\nCaused by: ${redactParams(String(cause.message ?? cause))}${cause.code ? ` (code ${String(cause.code)})` : ""}`;
    }
    const digest = (arg as { digest?: unknown }).digest;
    if (digest) out += `\nDigest: ${String(digest)}`;
    return out;
  }
  return arg;
}

let installed = false;

/** Wraps console.error and console.warn so every line goes through redactArg. */
export function installLogRedaction(): void {
  if (installed) return;
  installed = true;
  for (const level of ["error", "warn"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => original(...args.map(redactArg));
  }
}
