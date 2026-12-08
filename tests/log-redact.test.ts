import { describe, expect, it } from "vitest";
import { redactParams } from "../src/lib/log-redact";

describe("log redaction", () => {
  it("hides a failed query's parameters and keeps the rest", () => {
    const msg = "Failed query: insert into member (name, phone) values ($1, $2)\nparams: Rahima,+8801712345678\n    at foo (x.ts:1:1)";
    const out = redactParams(msg);
    expect(out).not.toContain("+8801712345678");
    expect(out).not.toContain("Rahima");
    expect(out).toContain("insert into member");
    expect(out).toContain("at foo");
  });
});
