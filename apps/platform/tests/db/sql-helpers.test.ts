/**
 * Issue 120: the reservations lock-order set-up read only `sql(...).out`,
 * and `sql()` answers an empty `out` whenever psql fails (a busy `docker
 * exec`, a dropped connection, a syntax error alike). So "no pair among 8
 * units" could not tell a failed query from an empty answer. A set-up that
 * needs a value asks `sqlValue()`, which throws psql's own error instead.
 */
import { describe, expect, it } from "vitest";
import { sql, sqlValue } from "./helpers";

describe("reading one value with psql in a test's set-up", () => {
  it("sql() answers an empty out on an error: the same as no rows, told apart only by failed", () => {
    const failed = sql("select 1/0;");
    const empty = sql("select 1 where false;");
    expect(failed.out).toBe("");
    expect(empty.out).toBe("");
    expect(failed.failed).toMatch(/division by zero/);
    expect(empty.failed).toBe("");
  });

  it("sqlValue() throws psql's error, so a failed query is never read as an empty answer", () => {
    expect(() => sqlValue("select 1/0;")).toThrow(/division by zero/);
    expect(sqlValue("select 1 where false;")).toBe("");
    expect(sqlValue("select 'a ' || 'b';")).toBe("a b");
  });
});
