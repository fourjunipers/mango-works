/**
 * Issue 120: the reservations lock-order set-up read only `sql(...).out`,
 * and `sql()` answers an empty `out` whenever psql fails (a busy `docker
 * exec`, a dropped connection, a syntax error alike). So "no pair among 8
 * units" could not tell a failed query from an empty answer. A set-up that
 * needs a value asks `sqlValue()`, which throws psql's own error instead.
 */
import { describe, expect, it } from "vitest";
import {
  psqlAnswer,
  runPsql,
  sql,
  sqlValue,
  sqlWithWarnings,
  type PsqlRun,
} from "./helpers";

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

/**
 * 24 Dec 2026: Node stops a call whose answer passes its limit (1 MiB unless
 * told otherwise). Such a call has no exit status and often nothing on
 * stderr, so it read as a success with a cut-off answer.
 */
describe("a call that Node stopped is never read as a success", () => {
  it.each([
    ["sql()", sql],
    ["sqlWithWarnings()", sqlWithWarnings],
  ])("%s: an answer of more than 1 MiB arrives whole", (_, call) => {
    const { out, failed } = call(
      "with x as (select repeat('long ', 600000) || 'end' as t) select octet_length(t) || ' ' || t from x;",
    );
    expect(failed).toBe("");
    const length = Number(out.slice(0, out.indexOf(" ")));
    expect(length).toBeGreaterThan(1_048_576);
    expect(out.length - String(length).length - 1).toBe(length);
    expect(out.endsWith("end")).toBe(true);
  });

  it("stopped by a limit: failed, with a text", () => {
    const { failed } = runPsql("select repeat('long ', 60000);", 1024);
    // Node's own words, or what docker wrote as it was stopped: which one is up to the machine.
    expect(failed).toMatch(/\S/);
  });

  const run = (more: Partial<PsqlRun>): PsqlRun => ({
    stdout: "",
    stderr: "",
    status: 0,
    signal: null,
    ...more,
  });
  const stopped = new Error("spawnSync docker ENOBUFS");
  it.each<[string, PsqlRun, string]>([
    ["ended well", run({}), ""],
    ["ended well, with a warning", run({ stderr: "WARNING:  a" }), ""],
    ["psql's own error first", run({ status: 3, stderr: "ERROR:  b", error: stopped }), "ERROR:  b"],
    ["stopped, nothing on stderr", run({ status: null, signal: "SIGTERM", error: stopped }), stopped.message],
    ["status 0, and stopped all the same", run({ error: stopped }), stopped.message],
    ["a signal alone", run({ status: null, signal: "SIGKILL" }), "psql ended with SIGKILL"],
    ["a status alone", run({ status: 137, stderr: "\n" }), "psql ended with status 137"],
    [
      "never started: no stdout, no stderr",
      run({ stdout: null, stderr: null, status: null, error: new Error("spawnSync docker ENOENT") }),
      "spawnSync docker ENOENT",
    ],
  ])("%s", (_, answered, failed) => {
    const got = psqlAnswer(answered);
    expect(got.failed).toBe(failed);
    expect([typeof got.out, typeof got.stderr]).toEqual(["string", "string"]);
  });
});
