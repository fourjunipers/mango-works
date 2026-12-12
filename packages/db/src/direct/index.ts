/**
 * `@mango/db/direct`: the scripts' direct connection (neon-move-plan.md row
 * 5.4 and the stage 5 build outline; §8b.6 (c); step 5.0 D1, D2, Fable F4).
 * Node only, for scripts and tests: ESLint refuses it in either app's app/,
 * lib/ and components/ (mango-entries/scripts-only).
 *
 * A pool from MW_DIRECT_DATABASE_URL (read in ./address.ts alone), and one
 * way to use it: runAs(pool, "service_role", callback), which runs the
 * callback inside one transaction that
 *   1. sets the role and the claims together, both local to it:
 *      `set local role service_role` and the constant claims
 *      `{"role":"service_role"}` (F4: app_role() reads the claims, so a
 *      service_role connection without them would read as nobody);
 *   2. checks that current_user is service_role and the claims are those
 *      before the callback runs (D2: Neon's owner may take other roles too),
 *      and again before the commit;
 *   3. sets the session's role and claims back, inside the transaction, on
 *      the server backend that ran it: `set_config('role', 'none', false)`
 *      and `set_config('request.jwt.claims', '', false)`. A session-level
 *      set after a local one in the same transaction is the value committed,
 *      so whatever the callback set for the session (a DO block's text is
 *      dollar-quoted and never read: the statement filter below is a guard,
 *      not a boundary) is undone on that backend. Then it reads, still
 *      inside, that current_user = session_user and the claims are empty,
 *      and refuses otherwise (rolled back, the connection destroyed,
 *      DirectError "session_not_reset");
 *   4. commits, or rolls back on any error, then reads the connection once
 *      more as a second check, destroying it if it is not its login role
 *      with no claims (after a commit: "connection_not_clean", the work
 *      committed). That read is a second check only: on Neon the address is
 *      pooled (PgBouncer, transaction mode), so it may run on another
 *      backend than the one the transaction ran on, and destroying our
 *      client connection does not close a backend. Step 3 is what keeps a
 *      pooled backend clean.
 * Any other role is refused before a connection is asked for, authenticated
 * included. The callback's client refuses a statement that would set
 * something for the session, change the role or the claims, end the
 * transaction, or carry a second statement (refusedStatement()).
 *
 * It reads no signing key and makes no token. Nothing it throws carries an
 * error's text, which can name the address, a row or a person: a database or
 * connection error becomes a DirectError holding the code alone. On Neon the
 * owner needs the bootstrap's grant of service_role (D1) or the switch is
 * refused with 42501.
 */
import type { PoolClient } from "pg";
import { directAddress, type DirectConfig } from "./address";
import { newPgPool, pgPoolOf, poolFrom, type DirectPool } from "./pool";

export type { DirectPool } from "./pool";
export type { DirectConfig } from "./address";

/** The one role the entry runs as. */
export type DirectRole = "service_role";

const CLAIMS = '{"role":"service_role"}';
const SET_ROLE = "set local role service_role";
const SET_CLAIMS = `select set_config('request.jwt.claims', '${CLAIMS}', true)`;
const CHECK =
  "select current_user, current_setting('request.jwt.claims', true) as claims";
/**
 * Read after the commit and after a rollback: the connection must be its
 * login role again (current_user = session_user) with no claims.
 */
const AFTER =
  "select current_user, session_user, current_setting('request.jwt.claims', true) as claims";
/**
 * Inside the transaction, after the callback and its check: the session's
 * role and claims set back on this backend (a session-level set after a
 * local one is the value the commit keeps), then read there.
 */
const RESET_SESSION =
  "select set_config('role', 'none', false), set_config('request.jwt.claims', '', false)";
const BEFORE_COMMIT =
  "select session_user, current_user, current_setting('request.jwt.claims', true) as claims";

type WhoRow = {
  current_user?: unknown;
  session_user?: unknown;
  claims?: unknown;
};

/** The login role (current_user = session_user) with no claims. */
const isLogin = (row: WhoRow | undefined) =>
  row !== undefined &&
  typeof row.session_user === "string" &&
  row.current_user === row.session_user &&
  (row.claims === null || row.claims === "");

export type DirectQueryResult<R> = { rows: R[]; rowCount: number | null };

export type DirectClient = {
  query<R = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<DirectQueryResult<R>>;
};

/** An error of this entry: its code, and a message that is only the code. */
export class DirectError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`direct: ${code}`);
    this.name = "DirectError";
    this.code = code;
  }
}

const SAFE_CODE = /^[A-Za-z0-9_]{1,40}$/;

/** A thrown database or connection error, kept to its code. */
function codeOnly(e: unknown): DirectError {
  if (e instanceof DirectError) return e;
  const code = (e as { code?: unknown } | null)?.code;
  return new DirectError(
    typeof code === "string" && SAFE_CODE.test(code) ? code : "unknown",
  );
}

/**
 * A pool at MW_DIRECT_DATABASE_URL (or the parts given). Refuses, without
 * repeating the address, when it is missing or not one this entry reads.
 */
export function directPool(
  config?: DirectConfig,
  options: { max?: number } = {},
): DirectPool {
  if (!config) {
    const a = directAddress();
    if (!a.ok)
      throw Object.assign(new Error(`direct: ${a.message}`), {
        code: "address",
      });
    config = a.config;
  }
  return poolFrom(newPgPool(config, options));
}

export { directAddress } from "./address";

/**
 * Runs `callback` inside one transaction as service_role (see the file's
 * head). Its result is returned after the commit; its own errors are passed
 * on as they are, after the rollback.
 */
export async function runAs<T>(
  pool: DirectPool,
  role: DirectRole,
  callback: (db: DirectClient) => Promise<T>,
): Promise<T> {
  if (role !== "service_role") throw new DirectError("role_refused");
  const pg = pgPoolOf(pool);
  let c: PoolClient;
  try {
    c = await pg.connect();
  } catch (e) {
    throw codeOnly(e);
  }
  let open = true;
  // Destroyed, never given back to the pool, unless it is shown clean.
  let destroy = true;
  const send = async (text: string) => {
    try {
      return await c.query(text);
    } catch (e) {
      throw codeOnly(e);
    }
  };
  const check = async () => {
    const row = (await send(CHECK)).rows[0] as
      { current_user?: unknown; claims?: unknown } | undefined;
    if (row?.current_user !== "service_role" || row?.claims !== CLAIMS)
      throw new DirectError("not_service_role");
  };
  /** After the commit or the rollback: the login role again, no claims. */
  const backToLogin = async (): Promise<boolean> => {
    try {
      return isLogin((await c.query(AFTER)).rows[0] as WhoRow | undefined);
    } catch {
      return false;
    }
  };
  const client: DirectClient = Object.freeze({
    query: async <R>(text: string, params?: unknown[]) => {
      if (!open) throw new DirectError("closed");
      if (typeof text !== "string" || refusedStatement(text) !== null)
        throw new DirectError("statement_refused");
      try {
        const r = await c.query(text, params as unknown[] | undefined);
        return { rows: r.rows as R[], rowCount: r.rowCount };
      } catch (e) {
        throw codeOnly(e);
      }
    },
  });
  try {
    await send("begin");
    try {
      await send(SET_ROLE);
      await send(SET_CLAIMS);
      await check();
      const result = await callback(client);
      open = false;
      await check();
      // Step 3: the session's role and claims set back on the backend that
      // ran the transaction, and read there, before the commit.
      await send(RESET_SESSION);
      const reset = (await send(BEFORE_COMMIT)).rows[0] as WhoRow | undefined;
      if (!isLogin(reset)) throw new DirectError("session_not_reset");
      await send("commit");
      // The work is committed. A second check only: on a pooled address this
      // read may run on another backend than the one just committed, so it
      // cannot vouch for that one (step 3 does). An unclean read here still
      // destroys our connection, and the caller learns it although the work
      // is committed.
      if (!(await backToLogin())) throw new DirectError("connection_not_clean");
      destroy = false;
      return result;
    } catch (e) {
      open = false;
      if (!(e instanceof DirectError && e.code === "connection_not_clean")) {
        try {
          await c.query("rollback");
          // A rollback undoes a session set made in the transaction; read
          // the connection again all the same.
          destroy =
            (e instanceof DirectError && e.code === "session_not_reset") ||
            !(await backToLogin());
        } catch {
          destroy = true;
        }
      }
      throw e;
    }
  } catch (e) {
    throw e instanceof DirectError || !isDatabaseError(e) ? e : codeOnly(e);
  } finally {
    open = false;
    // A connection not shown clean (its rollback or its last read failed, or
    // it is not its login role with no claims) is not given back to the pool.
    c.release(destroy ? true : undefined);
  }
}

function isDatabaseError(e: unknown): boolean {
  return (
    e instanceof Error &&
    typeof (e as { code?: unknown }).code === "string" &&
    "severity" in e
  );
}

/**
 * Why the callback's client refuses a statement, or null. Comments and
 * quoted text (strings, quoted names, dollar quotes) are read past, so a
 * word inside them counts for nothing.
 */
export function refusedStatement(text: string): string | null {
  const plain = withoutQuoted(text);
  if (plain === null) return "more than one statement";
  const parts = plain.split(";");
  if (parts.slice(1).some((p) => p.trim() !== ""))
    return "more than one statement";
  const words = parts[0].trim().toLowerCase().split(/\s+/);
  const [w0, w1, w2] = words;
  if (/\bset_config\s*\(/i.test(plain)) return "the claims or a setting";
  switch (w0) {
    case "set": {
      if (w1 === "role") return "a role change";
      if (w1 === "session" && w2 === "authorization") return "a role change";
      if (w1 === "local") {
        if (w2 === "role") return "a role change";
        if (w2 === "session") return "a role change";
        return null;
      }
      if (w1 === "transaction" || w1 === "constraints") return null;
      return "a session set";
    }
    case "reset":
    case "discard":
      return "a reset";
    case "begin":
    case "start":
    case "commit":
    case "end":
    case "abort":
      return "transaction control";
    case "rollback":
      return w1 === "to" ? null : "transaction control";
    case "prepare":
      return w1 === "transaction" ? "transaction control" : null;
    case "listen":
    case "unlisten":
      return "a session listen";
    default:
      return null;
  }
}

/** The text with comments and quoted parts blanked; null if one is left open. */
function withoutQuoted(text: string): string | null {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === "-" && next === "-") {
      const end = text.indexOf("\n", i);
      i = end === -1 ? text.length : end;
      out += " ";
    } else if (ch === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < text.length && depth > 0) {
        if (text[i] === "/" && text[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (text[i] === "*" && text[i + 1] === "/") {
          depth--;
          i += 2;
        } else i++;
      }
      if (depth > 0) return null;
      out += " ";
    } else if (ch === "'" || ch === '"') {
      i++;
      for (;;) {
        if (i >= text.length) return null;
        if (text[i] === ch) {
          if (text[i + 1] === ch) i += 2;
          else break;
        } else i++;
      }
      i++;
      out += " x ";
    } else if (ch === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i));
      if (m) {
        const end = text.indexOf(m[0], i + m[0].length);
        if (end === -1) return null;
        i = end + m[0].length;
        out += " x ";
      } else {
        out += ch;
        i++;
      }
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}
