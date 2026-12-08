import { sql } from "drizzle-orm";
import { getAppDb } from "@/db/client";

// Always run on request: a cached "ok" would hide a dead database.
export const dynamic = "force-dynamic";

/**
 * Liveness and readiness for the Docker health check and the uptime monitor.
 * Answers 200 only when the app can reach Postgres. Reveals nothing else.
 */
export async function GET(): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  try {
    await getAppDb().execute(sql`select 1`);
    return Response.json({ status: "ok" }, { headers });
  } catch (err) {
    console.error("[health] database unreachable:", err instanceof Error ? err.message : err);
    return Response.json({ status: "db_unreachable" }, { status: 503, headers });
  }
}
