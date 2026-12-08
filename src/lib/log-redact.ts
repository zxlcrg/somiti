/**
 * Keeps members' personal details out of the production server log.
 *
 * Drizzle puts a failed query's parameters in the error message
 * ("Failed query: ...\nparams: <name>,<phone>,..."), and some Postgres errors
 * quote the offending value ('invalid input syntax for type integer: "..."').
 * Both can hold names, phones or addresses. In production console.error and
 * console.warn go through redactArg, which keeps the query text, the error
 * code, constraint and table, and the stack, but never the values.
 *
 * Not covered, by design: with SMS_CONSOLE=1 (no SMS gateway yet) sign-in
 * codes and member messages are printed with console.log, phone included.
 */

/** "\nparams: ..." up to the first stack frame or the end, even across newlines in a value. */
const PARAMS = /\nparams: [\s\S]*?(?=\n {4}at |$)/g;
/** A double-quoted value inside a Postgres error message. */
const QUOTED = /"(?:[^"\\]|\\.)*"/g;

export function redactParams(text: string): string {
  return text.replace(PARAMS, "\nparams: [hidden]");
}

/** Only the stack frames ("    at ...") of an error, without its message. */
function frames(stack: string | undefined): string {
  return (stack ?? "")
    .split("\n")
    .filter((line) => /^ {4}at /.test(line))
    .join("\n");
}

interface PgLike {
  code?: unknown;
  constraint?: unknown;
  table?: unknown;
  column?: unknown;
  routine?: unknown;
  message?: unknown;
}

/** "code 23505, constraint x, table y": a database error's identifiers, never its values. */
function pgSummary(c: PgLike): string {
  const parts = [
    c.code ? `code ${String(c.code)}` : "",
    c.constraint ? `constraint ${String(c.constraint)}` : "",
    c.table ? `table ${String(c.table)}` : "",
    c.column ? `column ${String(c.column)}` : "",
  ].filter(Boolean);
  return parts.length ? `(${parts.join(", ")})` : "";
}

/** A message with Drizzle parameters and quoted values blanked. */
function cleanMessage(message: unknown): string {
  return typeof message === "string" ? redactParams(message).replace(QUOTED, '"[hidden]"') : "";
}

function isPgError(e: PgLike): boolean {
  return Boolean(e.code && (e.routine || e.constraint || e.table));
}

function redactError(err: Error, depth = 0): string {
  const e = err as Error & PgLike & { query?: unknown; params?: unknown; digest?: unknown };
  let head: string;
  if (typeof e.query === "string" && "params" in e) {
    // A DrizzleQueryError: rebuilt from its parts so no value can slip through.
    head = `${e.name}: Failed query: ${e.query}\nparams: [hidden]`;
  } else if (isPgError(e)) {
    head = [`${e.name}: ${cleanMessage(e.message)}`, pgSummary(e)].filter(Boolean).join(" ");
  } else {
    head = `${e.name}: ${redactParams(e.message)}`;
  }
  let out = `${head}\n${frames(e.stack)}`.trimEnd();
  const cause = e.cause;
  if (cause !== undefined && cause !== err) {
    if (cause instanceof Error && depth < 3) {
      out += `\nCaused by: ${redactError(cause, depth + 1)}`;
    } else if (cause && typeof cause === "object") {
      const c = cause as PgLike;
      out += `\nCaused by: ${[cleanMessage(c.message), pgSummary(c)].filter(Boolean).join(" ")}`;
    } else if (cause !== null) {
      out += `\nCaused by: ${cleanMessage(String(cause))}`;
    }
  }
  if (e.digest) out += `\nDigest: ${String(e.digest)}`;
  return out;
}

function isPlain(v: object): boolean {
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

export function redactArg(arg: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof arg === "string") return redactParams(arg);
  if (arg instanceof Error) return redactError(arg);
  // console.error({ ctx: { err } }) or [err, ...]: look inside plain objects and arrays,
  // a few levels deep. Anything else (Map, URL, class instances) is logged as it is.
  if (arg && typeof arg === "object" && depth < 4 && !seen.has(arg) && (Array.isArray(arg) || isPlain(arg))) {
    seen.add(arg);
    if (Array.isArray(arg)) return arg.map((v) => redactArg(v, depth + 1, seen));
    return Object.fromEntries(Object.entries(arg).map(([k, v]) => [k, redactArg(v, depth + 1, seen)]));
  }
  return arg;
}

let installed = false;

/** Wraps console.error and console.warn so every argument goes through redactArg. */
export function installLogRedaction(): void {
  if (installed) return;
  installed = true;
  for (const level of ["error", "warn"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => original(...args.map((a) => redactArg(a)));
  }
}
