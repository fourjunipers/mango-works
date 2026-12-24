/**
 * Removing a user (neon-move-plan.md D4, §8a point 4; step 4.6): our
 * disable and our wipe, platform_private.disable_user() and wipe_user() as
 * they stand. Never Better Auth's deleteUser, never GoTrue's delete, and no
 * statement here deletes anything itself:
 *
 *   disable  disabled_at set, their access gone (memberships,
 *            platform_admins, shop_members), their Better Auth sessions
 *            deleted, and their profile's role back to customer. The row stays,
 *            with their details. It always holds: a shop with no other owner,
 *            or one that somebody is changing at that moment, keeps the
 *            membership, which opens nothing, and the script names the shop.
 *            The way back is platform_private.enable_user(), by hand
 *            (docs/platform/lock-a-person.md).
 *   wipe     as the disable, and their personal details wiped (our email;
 *            the profile's name, email, WhatsApp and LINE id; a finished
 *            booking's delivery address), Better Auth's user deleted with
 *            its accounts and sessions. The row stays, disabled, as the
 *            record their history points at.
 *
 * A user with history is never deleted: nothing here can delete one.
 *
 * "Try again" (exit 75) for 40P01, which Postgres raises when it breaks a
 * deadlock: Better Auth's change of password with revokeOtherSessions takes
 * its rows in the other order (docs/PROGRESS.md, Neon step 4.3 item 10). The
 * same for 55P03 (the functions' 6-second lock timeout) and 57014. Each
 * function runs as one statement, so a refused call writes nothing.
 *
 * Local only, until a later step says otherwise: the address must be a
 * literal loopback address (127.0.0.1 or [::1]; not even the name
 * "localhost", which a hosts file could point anywhere) with no query, so
 * nothing pg reads from the string (`?host=`) can send it elsewhere. pg is
 * given the address's parts, never the string, and nothing printed carries
 * the address, a part of it, or an error's text: only our own words and an
 * error's code.
 */
import type pg from "pg";

export type RemovalAction = "disable" | "wipe";

/** What a disable left: shop ids, from disable_user()'s answer. */
export type Kept = { lastOwner: string[]; busy: string[]; marketShops: string[] };

export type RemovalResult =
  | { ok: true; action: RemovalAction; id: string; kept?: Kept }
  | { ok: false; kind: "bad_id" }
  | { ok: false; kind: "not_found" }
  | { ok: false; kind: "try_again"; code: string }
  | { ok: false; kind: "refused"; code: string };

/** The one thing removeUser() needs of a client: pg's Client and PoolClient both are. */
export type Queryable = {
  query(text: string, values: unknown[]): Promise<unknown>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STATEMENT: Record<RemovalAction, string> = {
  disable: "select platform_private.disable_user($1::uuid)",
  wipe: "select platform_private.wipe_user($1::uuid)",
};

/** The codes that mean the same call may simply be sent again. */
export const TRY_AGAIN_CODES: readonly string[] = ["40P01", "55P03", "57014"];

/** An error's code, if it has one of a plain shape; never its text. */
export function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Za-z0-9_]{1,40}$/.test(code) ? code : "unknown";
}

/** The shops a disable's answer names; undefined when it names none. */
function keptOf(result: unknown): Kept | undefined {
  const answer = (result as { rows?: { disable_user?: Record<string, unknown> }[] } | undefined)?.rows?.[0]
    ?.disable_user;
  const ids = (key: string) => {
    const value = answer?.[key];
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && UUID.test(v)) : [];
  };
  const kept = { lastOwner: ids("last_owner"), busy: ids("kept"), marketShops: ids("market_shops") };
  return kept.lastOwner.length + kept.busy.length + kept.marketShops.length > 0 ? kept : undefined;
}

export async function removeUser(
  client: Queryable,
  action: RemovalAction,
  id: string,
): Promise<RemovalResult> {
  if (!UUID.test(id)) return { ok: false, kind: "bad_id" };
  try {
    const kept = action === "disable" ? keptOf(await client.query(STATEMENT[action], [id])) : undefined;
    if (action === "wipe") await client.query(STATEMENT[action], [id]);
    return { ok: true, action, id, ...(kept ? { kept } : {}) };
  } catch (error) {
    const code = codeOf(error);
    if (TRY_AGAIN_CODES.includes(code)) return { ok: false, kind: "try_again", code };
    if (code === "P0002") return { ok: false, kind: "not_found" };
    return { ok: false, kind: "refused", code };
  }
}

// ---------------------------------------------------------------- the address

/** The variable the script reads its address from (an env file never committed). */
export const ADDRESS_VARIABLE = "MW_REMOVE_USER_DATABASE_URL";

const LOOPBACK = new Set(["127.0.0.1", "[::1]"]);

export type LocalAddress =
  | { ok: true; config: Pick<pg.ClientConfig, "host" | "port" | "user" | "password" | "database"> }
  | { ok: false; message: string };

/**
 * The address's parts for pg, only when it is plainly a local database. Every
 * refusal is in our own words: none repeats the address or any part of it.
 */
export function localDatabase(address: string | undefined): LocalAddress {
  const refuse = (why: string): LocalAddress => ({
    ok: false,
    message: `${ADDRESS_VARIABLE} ${why}: this script runs against a local database only (127.0.0.1 or [::1])`,
  });
  if (!address) return refuse("is not set");
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return refuse("is not an address");
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:")
    return refuse("is not a postgres address");
  if (!LOOPBACK.has(url.hostname)) return refuse("does not name a loopback address");
  if (url.search || url.hash) return refuse("has a query");
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!database || database.includes("/")) return refuse("names no database");
  const port = url.port ? Number(url.port) : 5432;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return refuse("has no valid port");
  return {
    ok: true,
    config: {
      host: url.hostname === "[::1]" ? "::1" : url.hostname,
      port,
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database,
    },
  };
}

// ---------------------------------------------------------------- the command

export type Output = { log(line: string): void; error(line: string): void };
export type Connect = (config: NonNullable<Extract<LocalAddress, { ok: true }>["config"]>) => Promise<
  Queryable & { end?: () => Promise<void> }
>;

export const USAGE = "usage: remove-user (--disable | --wipe) <user id>";

/** Exit codes: 0 done, 1 refused or failed, 2 not run (usage, address), 75 try again. */
export async function runCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  out: Output,
  connect: Connect,
): Promise<number> {
  if (argv.length !== 2 || (argv[0] !== "--disable" && argv[0] !== "--wipe")) {
    out.error(USAGE);
    return 2;
  }
  const action: RemovalAction = argv[0] === "--disable" ? "disable" : "wipe";
  const id = argv[1];
  if (!UUID.test(id)) {
    out.error("remove-user: the user id is not a uuid");
    return 2;
  }
  const address = localDatabase(env[ADDRESS_VARIABLE]);
  if (!address.ok) {
    out.error(`remove-user: ${address.message}`);
    return 2;
  }

  let client: Awaited<ReturnType<Connect>>;
  try {
    client = await connect(address.config);
  } catch (error) {
    out.error(`remove-user: could not connect to the local database (${codeOf(error)})`);
    return 1;
  }
  try {
    const result = await removeUser(client, action, id);
    if (result.ok) {
      out.log(`${action === "disable" ? "disabled" : "wiped"} ${id}`);
      for (const shop of result.kept?.lastOwner ?? [])
        out.log(`last owner of shop ${shop}: the membership is kept and opens nothing; give the shop another owner, then disable again`);
      for (const shop of result.kept?.busy ?? [])
        out.log(`shop ${shop} was busy: the membership is kept and opens nothing; disable again to remove it`);
      for (const shop of result.kept?.marketShops ?? [])
        out.log(`Moto Mangos shop ${shop} has no owner now`);
      return 0;
    }
    switch (result.kind) {
      case "try_again":
        out.error(`remove-user: try again (${result.code}); nothing was changed`);
        return 75;
      case "not_found":
        out.error(`remove-user: no user ${id}`);
        return 1;
      case "bad_id":
        out.error("remove-user: the user id is not a uuid");
        return 2;
      case "refused":
        out.error(`remove-user: refused (${result.code}); nothing was changed`);
        return 1;
    }
    return 1;
  } finally {
    await client.end?.().catch(() => undefined);
  }
}
