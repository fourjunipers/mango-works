// The runner's targets: the local new stack and Neon (staging, live). Never
// Supabase: its hosts are refused here, before any connection, and a
// database with Supabase's roles is refused again after connecting
// (runner.mts). `supabase db push` stays the tool for Supabase.
//
// The address is parsed here, once, and the runner connects with the parts
// (host, port, user, password, database), never by handing pg the string, so
// nothing can name another host than the one checked (a `?host=` parameter is
// refused outright).
import { execFileSync } from "node:child_process";

export type TargetName = "local" | "staging" | "live";
export type NeonApi = {
  apiBase: string;
  apiKey: string;
  projectId: string;
  branchId: string;
  database: string;
  endpointId: string;
};
export type Connection = {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  ssl: boolean;
};
export type Target = {
  name: TargetName;
  kind: "local" | "neon";
  host: string;
  port: number;
  database: string;
  ssl: boolean;
  connection: Connection;
  neon?: NeonApi;
  /** Everything that must never be printed: the address, its password, the API key. */
  secrets: string[];
};

export const TARGETS: TargetName[] = ["local", "staging", "live"];
const NEON_API = "https://console.neon.tech/api/v2";

/** Supabase's own domains. A host that is one of these, or ends with one, is
 * Supabase. Any host that names "supabase" at all is refused too, which
 * covers look-alikes (supabase.co.example.com, my-supabase-db…). */
const SUPABASE_DOMAINS = [
  "supabase.co",
  "supabase.com",
  "supabase.in",
  "supabase.net",
  "supabase.red",
  "supabase.io",
  "supabase.green",
];

function normaliseHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
}

export function refuseSupabaseHost(host: string): void {
  const h = normaliseHost(host);
  const isSupabase =
    SUPABASE_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`)) ||
    h.includes("supabase");
  if (isSupabase)
    throw new Error(
      "refused: the address names a Supabase host. The runner never targets Supabase; Supabase keeps `supabase db push`.",
    );
}

const isLoopback = (h: string) =>
  h === "localhost" ||
  h === "::1" ||
  /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);

function parseAddress(
  variable: string,
  value: string | undefined,
): Connection & { raw: string } {
  if (!value)
    throw new Error(`set ${variable} to the target's database address`);
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new Error(`${variable} is not a postgresql:// address`);
  }
  if (u.protocol !== "postgresql:" && u.protocol !== "postgres:")
    throw new Error(`${variable} is not a postgresql:// address`);
  // Supabase first, whatever else is wrong with the address.
  refuseSupabaseHost(u.hostname);
  for (const v of u.searchParams.values()) refuseSupabaseHost(v);
  for (const k of u.searchParams.keys())
    if (k !== "sslmode" && k !== "channel_binding")
      throw new Error(`${variable}: the parameter ${k} is not accepted`);
  const host = normaliseHost(u.hostname);
  if (!host) throw new Error(`${variable} must name its host`);
  if (/[%,/\s]/.test(host))
    throw new Error(`${variable}: the host is not a plain host name`);
  const database = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!database) throw new Error(`${variable} must name its database`);
  const sslmode = u.searchParams.get("sslmode");
  return {
    raw: value,
    host,
    port: u.port ? Number(u.port) : 5432,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database,
    ssl: sslmode !== null && sslmode !== "disable",
  };
}

/** The target named on the command line, from the environment. No default. */
export function parseTarget(
  name: string | undefined,
  env: Record<string, string | undefined>,
): Target {
  if (!name || !(TARGETS as string[]).includes(name))
    throw new Error(
      `name the target: --target ${TARGETS.join(" | ")} (there is no default)`,
    );
  const target = name as TargetName;

  if (target === "local") {
    const a = parseAddress(
      "MIGRATE_LOCAL_DATABASE_URL",
      env.MIGRATE_LOCAL_DATABASE_URL,
    );
    if (!isLoopback(a.host))
      throw new Error(
        "the local target must be a loopback address (localhost, 127.0.0.1, ::1)",
      );
    const { raw, ...connection } = a;
    return {
      name: target,
      kind: "local",
      host: a.host,
      port: a.port,
      database: a.database,
      ssl: a.ssl,
      connection,
      secrets: [raw, a.password].filter(Boolean),
    };
  }

  const prefix = `NEON_${target.toUpperCase()}`;
  const a = parseAddress(
    `${prefix}_DATABASE_URL`,
    env[`${prefix}_DATABASE_URL`],
  );
  if (!a.host.endsWith(".neon.tech"))
    throw new Error(`${prefix}_DATABASE_URL must be a Neon host (…neon.tech)`);
  const endpointId = a.host.split(".")[0];
  if (endpointId.endsWith("-pooler"))
    throw new Error(
      `${prefix}_DATABASE_URL is Neon's pooler: use the direct address (no -pooler). The runner's lock is a session lock, which a transaction pooler does not hold.`,
    );
  if (!/^ep-[a-z0-9-]+$/.test(endpointId))
    throw new Error(
      `${prefix}_DATABASE_URL: the host does not start with a Neon endpoint id (ep-…)`,
    );
  const need = (k: string) => {
    const v = env[`${prefix}_${k}`];
    if (!v) throw new Error(`set ${prefix}_${k}`);
    return v;
  };
  const apiKey = need("API_KEY");
  const projectId = need("PROJECT_ID");
  const branchId = need("BRANCH_ID");
  let apiBase = NEON_API;
  if (env.NEON_API_BASE) {
    // Only the tests' fake server: the key is sent to this address.
    let b: URL;
    try {
      b = new URL(env.NEON_API_BASE);
    } catch {
      throw new Error("NEON_API_BASE is not an address");
    }
    if (!isLoopback(normaliseHost(b.hostname)))
      throw new Error(
        "NEON_API_BASE may only be a loopback address (the tests' fake server)",
      );
    apiBase = env.NEON_API_BASE.replace(/\/+$/, "");
  }
  const { raw, ...connection } = a;
  return {
    name: target,
    kind: "neon",
    host: a.host,
    port: a.port,
    database: a.database,
    ssl: true,
    connection: { ...connection, ssl: true },
    neon: {
      apiBase,
      apiKey,
      projectId,
      branchId,
      database: a.database,
      endpointId,
    },
    secrets: [raw, a.password, apiKey].filter(Boolean),
  };
}

/** Live runs only from a checkout on main, with every migration committed,
 * at exactly origin/main: it fetches origin's main first, so a checkout that
 * is ahead of origin or behind it is refused (Fable's review of PR 158, A). */
export function assertLiveOnMain(target: TargetName, repoRoot: string): void {
  if (target !== "live") return;
  let branch = "";
  try {
    branch = execFileSync("git", ["symbolic-ref", "--short", "-q", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  } catch {
    branch = "";
  }
  if (branch !== "main")
    throw new Error(
      `refused: live runs only from main (this checkout is ${branch ? `on ${branch}` : "not on a branch"})`,
    );
  const dirty = execFileSync(
    "git",
    [
      "status",
      "--porcelain",
      "--untracked-files=all",
      "--",
      "supabase/migrations",
      "supabase/neon-only",
      "supabase/baseline",
    ],
    { cwd: repoRoot, encoding: "utf8", stdio: "pipe" },
  ).trim();
  if (dirty)
    throw new Error(
      `refused: live runs only from main with every migration committed; not committed:\n${dirty}`,
    );
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  try {
    git("fetch", "--quiet", "origin", "main");
  } catch (e) {
    throw new Error(
      `refused: live runs only at origin/main, and \`git fetch origin main\` failed: ${(e as { stderr?: string }).stderr?.trim() || (e as Error).message}`,
    );
  }
  let head = "";
  let remote = "";
  try {
    head = git("rev-parse", "--verify", "HEAD");
    remote = git("rev-parse", "--verify", "refs/remotes/origin/main");
  } catch {
    throw new Error(
      "refused: live runs only at origin/main, which this checkout cannot read",
    );
  }
  if (head !== remote)
    throw new Error(
      `refused: live runs only at origin/main; this checkout's HEAD is ${head.slice(0, 12)}, origin/main is ${remote.slice(0, 12)} (pull or push first)`,
    );
}
