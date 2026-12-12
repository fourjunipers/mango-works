// The smoke checks' rules (neon-move-plan.md, stage 5 build outline, row
// 5.6): what passes and what fails, with no database. Each check's detail
// carries a status, a code, a role or a count, never an error's message.
import { describe, expect, it } from "vitest";
import {
  judgeAnonRead,
  judgeHeldLock,
  judgeNoToken,
  judgeRefused,
  judgeRows,
  judgeTimeout,
  NIL_UUID,
  STATEMENT_TIMEOUT,
} from "./judge";

const SECRET = "eyJhbGciOiJFUzI1NiJ9.secret-looking-text";
const failure = (code: string | undefined) => ({
  data: null,
  error: { code, message: `${SECRET} in the message` },
});

describe("(a) a call with no token", () => {
  it("passes on 401 only", () => {
    expect(judgeNoToken(401)).toEqual({ pass: true, detail: "HTTP 401" });
    for (const status of [200, 204, 400, 403, 404, 500, 503])
      expect(judgeNoToken(status)).toEqual({
        pass: false,
        detail: `HTTP ${status}`,
      });
  });
});

describe("(b) an anon read of a public table", () => {
  it("passes with rows and no error", () => {
    expect(judgeAnonRead({ data: [{ key: "car" }], error: null })).toEqual({
      pass: true,
      detail: "1 row",
    });
  });

  it("fails on an error (its code only), on no rows, on a non-list", () => {
    expect(judgeAnonRead(failure("42501"))).toEqual({
      pass: false,
      detail: "error 42501",
    });
    expect(judgeAnonRead({ data: [], error: null })).toEqual({
      pass: false,
      detail: "0 rows",
    });
    expect(judgeAnonRead({ data: { key: "car" }, error: null }).pass).toBe(
      false,
    );
  });
});

describe("(c) statement_timeout through request_settings()", () => {
  const settings = (role: string, timeout: string) => ({
    data: { role, sub: null, statement_timeout: timeout, role_setting: role },
    error: null,
  });

  it("is 8 s", () => expect(STATEMENT_TIMEOUT).toBe("8s"));

  it("passes when the call ran as the role named and the timeout is 8 s", () => {
    for (const role of ["anon", "authenticated", "service_role"] as const)
      expect(judgeTimeout(role, settings(role, "8s"))).toEqual({
        pass: true,
        detail: `ran as ${role}, statement_timeout 8s`,
      });
  });

  it("fails on another timeout, another role, an error or no answer", () => {
    expect(judgeTimeout("anon", settings("anon", "3s"))).toEqual({
      pass: false,
      detail: "ran as anon, statement_timeout 3s",
    });
    expect(judgeTimeout("authenticated", settings("anon", "8s"))).toEqual({
      pass: false,
      detail: "ran as anon, statement_timeout 8s",
    });
    expect(judgeTimeout("service_role", failure("PGRST202"))).toEqual({
      pass: false,
      detail: "error PGRST202",
    });
    expect(judgeTimeout("anon", { data: null, error: null }).pass).toBe(false);
  });

  it("never repeats a value it can't vouch for as a role or a setting", () => {
    const odd = judgeTimeout("anon", settings(SECRET, `${SECRET}s`));
    expect(odd.pass).toBe(false);
    expect(odd.detail).not.toContain("secret");
  });
});

describe("(d) one of the 14 with the admin's own token", () => {
  it("uses the nil uuid", () =>
    expect(NIL_UUID).toBe("00000000-0000-0000-0000-000000000000"));

  it("passes on 42501 only", () => {
    expect(judgeRefused(failure("42501"))).toEqual({
      pass: true,
      detail: "refused 42501",
    });
  });

  it("fails on any other answer: another code, ok: false, ok: true, nothing", () => {
    for (const code of ["PGRST202", "PGRST301", "42883", "22023", "P0001"])
      expect(judgeRefused(failure(code))).toEqual({
        pass: false,
        detail: `error ${code}`,
      });
    expect(judgeRefused(failure(undefined))).toEqual({
      pass: false,
      detail: "error with no code",
    });
    expect(
      judgeRefused({ data: { ok: false, reason: "not_allowed" }, error: null }),
    ).toEqual({ pass: false, detail: "answered ok: false, not_allowed" });
    expect(
      judgeRefused({ data: { ok: false, reason: "not_found" }, error: null }),
    ).toEqual({ pass: false, detail: "answered ok: false, not_found" });
    expect(judgeRefused({ data: { ok: true }, error: null })).toEqual({
      pass: false,
      detail: "answered ok: true",
    });
    expect(judgeRefused({ data: null, error: null })).toEqual({
      pass: false,
      detail: "answered with no error",
    });
  });

  it("never repeats an error's message or an odd reason", () => {
    const r = judgeRefused({
      data: { ok: false, reason: SECRET },
      error: null,
    });
    expect(r.pass).toBe(false);
    expect(r.detail).not.toContain("secret");
    expect(judgeRefused(failure(SECRET)).detail).not.toContain("secret");
  });
});

describe("exactlyOne() and atMostOne() (Neon branch only)", () => {
  it("expects PGRST116 where the helper must refuse, and null where it may answer none", () => {
    expect(
      judgeRows("refused", { data: null, error: { code: "PGRST116" } }),
    ).toEqual({ pass: true, detail: "error PGRST116" });
    expect(judgeRows("refused", { data: { key: "car" }, error: null })).toEqual(
      { pass: false, detail: "answered a row" },
    );
    expect(judgeRows("none", { data: null, error: null })).toEqual({
      pass: true,
      detail: "answered no row",
    });
    expect(
      judgeRows("none", { data: null, error: { code: "PGRST116" } }),
    ).toEqual({ pass: false, detail: "error PGRST116" });
  });
});

describe("a held lock (Neon branch only)", () => {
  it("passes on 55P03 after the function's own 6 s and before the 8 s", () => {
    expect(judgeHeldLock({ code: "55P03", ms: 6012 })).toEqual({
      pass: true,
      detail: "55P03 after 6.0 s",
    });
  });

  it("fails too soon, too late, on another code or none", () => {
    expect(judgeHeldLock({ code: "55P03", ms: 120 }).pass).toBe(false);
    expect(judgeHeldLock({ code: "55P03", ms: 8000 }).pass).toBe(false);
    expect(judgeHeldLock({ code: "57014", ms: 8001 })).toEqual({
      pass: false,
      detail: "57014 after 8.0 s",
    });
    expect(judgeHeldLock({ code: null, ms: 6500 })).toEqual({
      pass: false,
      detail: "no error after 6.5 s",
    });
  });
});
