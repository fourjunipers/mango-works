// Better Auth for step 4.0's trials (T4, T6, T7, T8), on the local stack's
// database (compose project mw-neon-trials, port 56532). Its tables live in a
// schema of their own (`better_auth`, never `auth`) under a login role of its
// own that can reach nothing else, as §8b.5 says. Local throwaway values only.
import { randomBytes } from "node:crypto";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import pg from "pg";

export const SUPER = "postgresql://postgres:postgres@127.0.0.1:56532/postgres";
const LOGIN = "ba_login";
const LOGIN_PASSWORD = "ba-login-local-trial-only";
export const AUTH_DB = `postgresql://${LOGIN}:${LOGIN_PASSWORD}@127.0.0.1:56532/postgres`;

export async function superSql<R extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<R[]> {
  const c = new pg.Client({ connectionString: SUPER });
  await c.connect();
  try {
    return (await c.query<R>(text, params)).rows;
  } finally {
    await c.end();
  }
}

export function pool() {
  return new pg.Pool({
    connectionString: AUTH_DB,
    options: "-c search_path=better_auth",
    max: 10,
  });
}

export type Hook = (session: Record<string, unknown>, ctx: any) => Promise<unknown> | unknown;

export type AppOptions = {
  name: string;
  port: number;
  secret?: string;
  cacheMaxAge?: number; // seconds; 0 = cookie cache off
  beforeSessionCreate?: Hook;
  db?: pg.Pool;
};

export function app(o: AppOptions) {
  const baseURL = `http://localhost:${o.port}`;
  const secret = o.secret ?? randomBytes(32).toString("base64url");
  const auth = betterAuth({
    appName: o.name,
    baseURL,
    secret,
    database: o.db ?? pool(),
    emailAndPassword: { enabled: true },
    session: {
      cookieCache:
        (o.cacheMaxAge ?? 0) > 0
          ? { enabled: true, maxAge: o.cacheMaxAge }
          : { enabled: false },
    },
    advanced: {
      database: { generateId: "uuid" },
      cookiePrefix: o.name,
    },
    databaseHooks: o.beforeSessionCreate
      ? {
          session: {
            create: {
              before: async (s, ctx) =>
                (await o.beforeSessionCreate!(s as Record<string, unknown>, ctx)) as never,
            },
          },
        }
      : undefined,
    logger: { disabled: true },
    telemetry: { enabled: false },
  });
  return { auth, baseURL, secret, name: o.name };
}

export type App = ReturnType<typeof app>;

/** A browser: one cookie jar per app it talks to. */
export class Browser {
  jar = new Map<string, string>();
  a: App;
  constructor(a: App) {
    this.a = a;
  }
  cookieHeader() {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  take(res: Response) {
    for (const sc of res.headers.getSetCookie()) {
      const [pair, ...attrs] = sc.split(";");
      const i = pair.indexOf("=");
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      const expired = attrs.some((a) => /max-age=0\b/i.test(a.trim())) || v === "";
      if (expired) this.jar.delete(k);
      else this.jar.set(k, v);
    }
  }
  async send(method: "GET" | "POST", path: string, body?: unknown) {
    const res = await this.a.auth.handler(
      new Request(`${this.a.baseURL}/api/auth${path}`, {
        method,
        headers: {
          origin: this.a.baseURL,
          ...(body ? { "content-type": "application/json" } : {}),
          ...(this.jar.size ? { cookie: this.cookieHeader() } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
    this.take(res);
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json: json as Record<string, any> | null };
  }
  signUp(email: string, password: string, name = "Trial") {
    return this.send("POST", "/sign-up/email", { email, password, name });
  }
  signIn(email: string, password: string) {
    return this.send("POST", "/sign-in/email", { email, password });
  }
  session(fresh = false) {
    return this.send("GET", `/get-session${fresh ? "?disableCookieCache=true" : ""}`);
  }
}

/** A fresh `better_auth` schema with its own login role; tables from Better Auth's own migrations. */
export async function resetAuthSchema() {
  await superSql(`
    drop schema if exists better_auth cascade;
    do $$ begin
      if not exists (select from pg_roles where rolname = '${LOGIN}') then
        create role ${LOGIN} login password '${LOGIN_PASSWORD}';
      end if;
    end $$;
    create schema better_auth authorization ${LOGIN};
    revoke all on schema better_auth from public;
    revoke all on schema public from ${LOGIN};
  `);
  const p = pool();
  try {
    const a = app({ name: "migrate", port: 56600, db: p });
    const { runMigrations } = await getMigrations(a.auth.options);
    await runMigrations();
  } finally {
    await p.end();
  }
}

export const count = async (table: string, where = "true", params: unknown[] = []) =>
  Number(
    (await superSql<{ n: string }>(`select count(*) as n from better_auth."${table}" where ${where}`, params))[0].n,
  );

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
