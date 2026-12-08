import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installLogRedaction, redactArg, redactParams } from "../src/lib/log-redact";
import { owner } from "./helpers";

const PHONE = "+8801712345678";
const ADDRESS = "House 12, Road 3\nMirpur";

/** Fails a real query through Drizzle and returns the error it throws. */
async function failedQuery(query: ReturnType<typeof sql>): Promise<unknown> {
  try {
    await owner.db.execute(query);
  } catch (err) {
    return err;
  }
  throw new Error("query did not fail");
}

describe("log redaction", () => {
  afterEach(() => vi.restoreAllMocks());

  it("hides a failed query's parameters and keeps the rest", () => {
    const msg = `Failed query: insert into member (name, phone) values ($1, $2)\nparams: Rahima,${PHONE}\n    at foo (x.ts:1:1)`;
    const out = redactParams(msg);
    expect(out).not.toContain(PHONE);
    expect(out).not.toContain("Rahima");
    expect(out).toContain("insert into member");
    expect(out).toContain("at foo");
  });

  it("hides every parameter even when one spans several lines", () => {
    const msg = `Failed query: update member set address = $1, phone = $2\nparams: ${ADDRESS},${PHONE}\n    at foo (x.ts:1:1)`;
    const out = redactParams(msg);
    expect(out).not.toContain("Mirpur");
    expect(out).not.toContain(PHONE);
    expect(out).toContain("at foo");
  });

  it("cleans a real Drizzle error, including the database's own message", async () => {
    const err = await failedQuery(sql`select ${`${ADDRESS},${PHONE}`}::int`);
    const out = String(redactArg(err));
    expect(out).toContain("Failed query: select $1::int");
    expect(out).toContain("code 22P02");
    expect(out).not.toContain("Mirpur");
    expect(out).not.toContain(PHONE);
  });

  it("cleans errors inside an object or array", async () => {
    const err = await failedQuery(sql`select ${PHONE}::int`);
    expect(JSON.stringify(redactArg({ where: "save", err }))).not.toContain("12345678");
    expect(JSON.stringify(redactArg([err]))).not.toContain("12345678");
  });

  it("names a database error once, without repeating it", async () => {
    const err = await failedQuery(sql`select ${PHONE}::int`);
    const out = String(redactArg(err));
    const cause = (err as { cause: Error }).cause;
    const pgOut = String(redactArg(cause));
    expect(pgOut.match(/error:/g)).toHaveLength(1);
    expect(pgOut).toContain("code 22003");
    expect(out.match(/Caused by:/g)).toHaveLength(1);
    expect(out.match(/error: value/g)).toHaveLength(1);
  });

  it("looks a few levels into plain objects and leaves other objects alone", async () => {
    const err = await failedQuery(sql`select ${PHONE}::int`);
    expect(JSON.stringify(redactArg({ ctx: { inner: [err] } }))).not.toContain("12345678");
    const map = new Map([["a", 1]]);
    expect(redactArg(map)).toBe(map);
  });

  it("wraps console.error once installed", async () => {
    const seen: unknown[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void seen.push(...args));
    installLogRedaction();
    const err = await failedQuery(sql`select ${PHONE}::int`);
    console.error("save failed", err);
    expect(seen.map(String).join("\n")).not.toContain("12345678");
    expect(seen.map(String).join("\n")).toContain("save failed");
  });
});
