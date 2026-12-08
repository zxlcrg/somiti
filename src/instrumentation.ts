import type { Instrumentation } from "next";

/** Runs once when the server starts. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NODE_ENV === "production") {
    const { installLogRedaction } = await import("./lib/log-redact");
    installLogRedaction();
  }
}

/**
 * Called by Next.js for every error thrown while serving a request. Logs a
 * one-line summary and pings the operator's phone (see src/lib/alert.ts).
 * The full error is already in the server log, under the same digest.
 */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NODE_ENV !== "production") return;
  const err = error as Error & { digest?: string };
  const path = request.path.split("?")[0] ?? "";
  const { sendAlert } = await import("./lib/alert");
  await sendAlert(
    `${context.routePath}:${err.name}`,
    "Somiti: server error",
    [
      `Where: ${context.routerKind} ${context.routeType} ${context.routePath} (${request.method} ${path})`,
      `Error: ${err.name}`,
      err.digest ? `Log reference: ${err.digest}` : "",
      `Time: ${new Date().toISOString()}`,
    ]
      .filter(Boolean)
      .join("\n"),
  );
};
