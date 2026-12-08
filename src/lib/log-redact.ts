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

/** A database error by its codes; the message only with quoted values blanked. */
function describeCause(cause: unknown, depth: number): string {
  if (!cause || typeof cause !== "object") return redactParams(String(cause)).replace(QUOTED, '"[hidden]"');
  if (cause instanceof Error && depth < 3) return redactError(cause, depth + 1);
  const c = cause as PgLike;
  const parts = [
    c.code ? `code ${String(c.code)}` : "",
    c.constraint ? `constraint ${String(c.constraint)}` : "",
    c.table ? `table ${String(c.table)}` : "",
    c.column ? `column ${String(c.column)}` : "",
  ].filter(Boolean);
  const msg = typeof c.message === "string" ? redactParams(c.message).replace(QUOTED, '"[hidden]"') : "";
  return [msg, parts.length ? `(${parts.join(", ")})` : ""].filter(Boolean).join(" ");
}

function redactError(err: Error, depth = 0): string {
  const e = err as Error & PgLike & { query?: unknown; params?: unknown; digest?: unknown };
  let head: string;
  if (typeof e.query === "string" && "params" in e) {
    // A DrizzleQueryError: rebuild the message from its parts so no value can slip through.
    head = `${e.name}: Failed query: ${e.query}\nparams: [hidden]`;
  } else if (e.code && (e.routine || e.constraint || e.table)) {
    // A pg DatabaseError of its own.
    head = `${e.name}: ${describeCause(e, depth)}`;
  } else {
    head = `${e.name}: ${redactParams(e.message)}`;
  }
  let out = `${head}\n${frames(e.stack)}`.trimEnd();
  if (e.cause !== undefined && depth < 3) out += `\nCaused by: ${describeCause(e.cause, depth)}`;
  if (e.digest) out += `\nDigest: ${String(e.digest)}`;
  return out;
}

export function redactArg(arg: unknown, depth = 0): unknown {
  if (typeof arg === "string") return redactParams(arg);
  if (arg instanceof Error) return redactError(arg);
  if (depth === 0 && arg && typeof arg === "object") {
    // console.error({ err }) or [err, ...]: redact one level down.
    if (Array.isArray(arg)) return arg.map((v) => redactArg(v, 1));
    return Object.fromEntries(Object.entries(arg).map(([k, v]) => [k, redactArg(v, 1)]));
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
