/**
 * The smoke checks' rules (neon-move-plan.md, stage 5 build outline, row
 * 5.6): what passes and what fails. No I/O here: ./live.ts and the Neon
 * branch's list send the calls and hand the answers in.
 *
 * A result's detail is built from our own words and a status, an error
 * code, a role name, a setting or a count, each read through a pattern.
 * It never carries an error's message, a token, an address or a key: the
 * platform-admin page shows it, and the runner prints it.
 */

/** The API's statement timeout on Neon (the login role's, spike point 6). */
export const STATEMENT_TIMEOUT = "8s";

/** Every id of (d)'s call: names no row, so a refusal that failed writes nothing (F3). */
export const NIL_UUID = "00000000-0000-0000-0000-000000000000";

export type Verdict = { pass: boolean; detail: string };
export type CheckResult = Verdict & { id: string };

/** The live-safe checks' ids, in the order ./live.ts runs them. */
export const LIVE_CHECK_IDS = [
  "no_token",
  "anon_read",
  "timeout_anon",
  "timeout_authenticated",
  "timeout_service_role",
  "price_writer_refused",
] as const;
export type LiveCheckId = (typeof LIVE_CHECK_IDS)[number];

/**
 * The Neon-branch checks' gate (runBranchChecks() and smokeShop() take it),
 * made only by the runner's checkBranchTarget() (smoke/target.mts) from its
 * own env file and the same run's live-safe answer. Declared here, once: a
 * type only, so the target check need not name the Neon-branch list's file
 * (import-graph.test.ts keeps that to the runner and the stack test).
 */
export type BranchGate =
  { ok: true; scope: "branch" } | { ok: false; reason: string };

/** A supabase-js answer, as far as the rules read it. */
export type Answer = {
  data: unknown;
  error: { code?: string } | null;
};

const SAFE = /^[A-Za-z0-9_]{1,40}$/;
const ROLE = /^[a-z_]{1,40}$/;
const SETTING = /^[0-9]{1,6}(ms|s|min)?$/;

const safe = (value: unknown, pattern = SAFE): string | null =>
  typeof value === "string" && pattern.test(value) ? value : null;

function errorDetail(error: { code?: string }): string {
  if (error.code === undefined || error.code === "")
    return "error with no code";
  return `error ${safe(error.code) ?? "with an unreadable code"}`;
}

/** (a) A call with no token is refused: 401. */
export function judgeNoToken(status: number): Verdict {
  return { pass: status === 401, detail: `HTTP ${status}` };
}

/** (b) An anon read of a public table answers rows. */
export function judgeAnonRead(answer: Answer): Verdict {
  if (answer.error) return { pass: false, detail: errorDetail(answer.error) };
  if (!Array.isArray(answer.data))
    return { pass: false, detail: "answered something other than rows" };
  const n = answer.data.length;
  return { pass: n > 0, detail: `${n} ${n === 1 ? "row" : "rows"}` };
}

/**
 * (c) public.request_settings() ran as `role` (a check can't pass while
 * running as another), with statement_timeout 8 s.
 */
export function judgeTimeout(
  role: "anon" | "authenticated" | "service_role",
  answer: Answer,
): Verdict {
  if (answer.error) return { pass: false, detail: errorDetail(answer.error) };
  const data = answer.data as
    { role?: unknown; statement_timeout?: unknown } | null | undefined;
  if (!data || typeof data !== "object")
    return { pass: false, detail: "answered no settings" };
  const ranAs = safe(data.role, ROLE);
  const timeout = safe(data.statement_timeout, SETTING);
  return {
    pass: data.role === role && data.statement_timeout === STATEMENT_TIMEOUT,
    detail: `ran as ${ranAs ?? "an unreadable role"}, statement_timeout ${timeout ?? "unreadable"}`,
  };
}

/**
 * (d) One of the 14 price-writing functions, called with the admin's own
 * token, is refused 42501, and passes on nothing else: an `ok: false`
 * answer means the call was let in (F3).
 */
export function judgeRefused(answer: Answer): Verdict {
  if (answer.error)
    return answer.error.code === "42501"
      ? { pass: true, detail: "refused 42501" }
      : { pass: false, detail: errorDetail(answer.error) };
  const data = answer.data as { ok?: unknown; reason?: unknown } | null;
  if (data && typeof data === "object" && "ok" in data) {
    if (data.ok === true) return { pass: false, detail: "answered ok: true" };
    return {
      pass: false,
      detail: `answered ok: false, ${safe(data.reason) ?? "an unreadable reason"}`,
    };
  }
  return { pass: false, detail: "answered with no error" };
}

/**
 * exactlyOne() and atMostOne() (Neon branch only): "refused" where the
 * helper must give PGRST116 (0 rows for exactlyOne, several for either),
 * "none" where atMostOne() answers no row.
 */
export function judgeRows(expect: "refused" | "none", answer: Answer): Verdict {
  if (answer.error)
    return {
      pass: expect === "refused" && answer.error.code === "PGRST116",
      detail: errorDetail(answer.error),
    };
  if (answer.data !== null) return { pass: false, detail: "answered a row" };
  return { pass: expect === "none", detail: "answered no row" };
}

/**
 * A held lock (Neon branch only): the call waits out its own 6-second lock
 * timeout and answers 55P03 (which its callers answer `try_again`,
 * packages/booking/src/try-again.ts), before the API's 8 seconds.
 */
export function judgeHeldLock({
  code,
  ms,
}: {
  code: string | null;
  ms: number;
}): Verdict {
  const after = `after ${(ms / 1000).toFixed(1)} s`;
  if (code === null) return { pass: false, detail: `no error ${after}` };
  return {
    pass: code === "55P03" && ms >= 6000 && ms < 8000,
    detail: `${safe(code) ?? "an unreadable code"} ${after}`,
  };
}
