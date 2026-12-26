/**
 * A built app against the local new stack (Neon move step 5.2; neon-move-plan.md
 * §7.5, "Stage 5 build outline"): the app's real `npm run build` and `next
 * start`, with the switch on (NEXT_PUBLIC_MW_SIGN_IN=better-auth, which moves
 * sign-in and the data path together; Q1 (a)), its data through PostgREST
 * and its sign-in through Better Auth's tables on the stack.
 *
 * Every value comes from the stack itself: the switch, MW_DATA_API_URL and
 * the signing key from dataPathEnv() (the stack's throwaway key A, which its
 * PostgREST trusts), MW_JWKS the stack's public set (servedKeySetEnv(),
 * which the prebuild requires beside the key), Better Auth's
 * database address as better_auth_login on the stack, a new random
 * MW_BETTER_AUTH_SECRET per bring-up, MW_SITE_URL the origin the app is
 * served on, and sign-in mail captured (MW_SIGN_IN_EMAIL=capture). No hosted
 * service, no real secret, no Google or LINE pair (both providers absent,
 * so the instance offers email only), unless the caller asks for fake
 * providers (step 4.7): made-up pairs, and Google's and LINE's token
 * endpoints answered by built-app-providers.mjs, loaded into `next start`
 * only.
 *
 * The data path reaches PostgREST through startPassThroughProxy(): /rest/v1
 * on the stack's proxy port, every request sent on as the app made it (its
 * own token, unchanged; unlike the database suites' startRestProxy(), which
 * signs each token afresh).
 *
 * The built app's captured mail is relayed to a file (built-app-mail.mjs,
 * loaded into `next start` only), read with readMail().
 *
 * Used by packages/db/built/*.built.test.mts (npm run test:built-apps -w
 * @mango/db) and by packages/db/testing/built-app-up.mts, which brings an app up and
 * keeps it up (step 4.7's Playwright starts from it; docs/platform/new-stack.md).
 * Test code only.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { dataPathEnv, servedKeySetEnv } from "./data-path-env.mts";
import { newStack } from "./stack.mts";

export type BuiltAppName = "platform" | "marketplace";

export const REPO = join(import.meta.dirname, "../../..");
const NEXT = join(REPO, "node_modules", "next", "dist", "bin", "next");
const MAIL_PRELOAD = join(import.meta.dirname, "built-app-mail.mjs");
/** Fake Google and LINE token endpoints, loaded into `next start` only (step 4.7). */
export const PROVIDERS_PRELOAD = join(import.meta.dirname, "built-app-providers.mjs");
/**
 * The pretend Google Drive (file storage part 1), loaded into `next start`
 * only, and only when a test asks for it: it comes alive with both of its
 * switches and a site on http://localhost (pretend-drive-guard.test.mts).
 */
export const PRETEND_DRIVE_PRELOAD = join(import.meta.dirname, "pretend-drive.mjs");

/**
 * Made-up Google and LINE pairs for a built app whose providers are faked
 * (built-app-providers.mjs): no real client or channel, and the made-up LINE
 * channel secret is what the fake signs LINE's ID token with. Not secrets.
 */
export const FAKE_PROVIDER_ENV = {
  MW_GOOGLE_CLIENT_ID: "fake-google-client.apps.example.test",
  MW_GOOGLE_CLIENT_SECRET: "fake-google-secret-for-built-apps",
  MW_LINE_CHANNEL_ID: "2000000047",
  MW_LINE_CHANNEL_SECRET: "fake-line-channel-secret-for-built-apps",
  NEXT_PUBLIC_AUTH_PROVIDERS: "line,google",
} as const;

/**
 * Variables a developer's own env file (apps/<app>/.env.local) could hold:
 * set empty here, so Next's own env loading, which never replaces a variable
 * that is set, cannot bring a real key, a hosted address or a provider pair
 * into a built app under test.
 */
export const BLANKED = [
  "SUPABASE_SERVICE_ROLE_KEY",
  "RESEND_API_KEY",
  "EMAIL_SENDING",
  "EMAIL_SENDING_SINCE",
  "EMAIL_FROM",
  "OUTBOX_SEND_SECRET",
  "MW_GOOGLE_CLIENT_ID",
  "MW_GOOGLE_CLIENT_SECRET",
  "MW_LINE_CHANNEL_ID",
  "MW_LINE_CHANNEL_SECRET",
  "NEXT_PUBLIC_AUTH_PROVIDERS",
  "NEXT_PUBLIC_SENTRY_DSN",
  "SENTRY_AUTH_TOKEN",
  "ADMIN_EMAILS",
  "CRON_SECRET",
  "LINE_LOGIN_CHANNEL_ID",
  "LINE_LOGIN_CHANNEL_SECRET",
  "LINE_MESSAGING_CHANNEL_SECRET",
  "LINE_MESSAGING_ACCESS_TOKEN",
  "STRIPE_SECRET_KEY",
  "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "STRIPE_RESTRICTED_KEY",
  "STRIPE_ACCOUNT_ID",
  "STRIPE_MESSAGE_SECRET",
  "STRIPE_MESSAGE_SECRET_NEW",
  "WHATSAPP_TOKEN",
  "WHATSAPP_PHONE_NUMBER_ID",
  "GOOGLE_PLACES_SERVER_KEY",
  "NEXT_PUBLIC_GOOGLE_MAPS_API_KEY",
  "NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID",
  "DEMO_PASSWORD",
  "DEMO_ADMIN_PASSWORD",
  "STAGING_DB_URL",
  "STAGING_SUPABASE_URL",
  "STAGING_SUPABASE_SECRET_KEY",
  "STAGING_ANON_KEY",
  // File storage: a developer's own Google client and keys never reach a
  // built app under test. A test gives made-up ones at `next start`.
  "FILES_GOOGLE_CLIENT_ID",
  "FILES_GOOGLE_CLIENT_SECRET",
  "FILES_KEYS",
  "FILES_DB_SECRET",
  // The booking pages: closed unless a test opens them at `next start`.
  "BOOKING_ENVIRONMENT",
  "BOOKING_DB_SECRET",
  // The payment engine: off unless a test switches it on at `next start`.
  "PAYMENTS_DB_SECRET",
  "PAYMENTS_ENVIRONMENT",
] as const;

/**
 * The app's Sentry address: blank (Sentry off) unless a test names its own
 * collector, which must be on 127.0.0.1, so nothing leaves the machine.
 */
export function sentryEnv(sentryDsn = ""): { NEXT_PUBLIC_SENTRY_DSN: string } {
  if (sentryDsn && new URL(sentryDsn).hostname !== "127.0.0.1")
    throw new Error("a built app's Sentry collector must be on 127.0.0.1");
  return { NEXT_PUBLIC_SENTRY_DSN: sentryDsn };
}

/** better_auth_login's address on the stack (its local password). */
function betterAuthAddress(env: NodeJS.ProcessEnv): string {
  const u = new URL(newStack(env).dbUrl);
  u.username = "better_auth_login";
  u.password = env.MW_STACK_BETTER_AUTH_PASSWORD ?? "better-auth-local";
  return u.toString();
}

/**
 * The environment a built app is built and served with: the caller's, the
 * keys above blanked, and the stack's own values. `origin` is where it will
 * be served (MW_SITE_URL).
 */
export function builtAppEnv(
  origin: string,
  env: NodeJS.ProcessEnv = process.env,
  { fakeProviders = false, sentryDsn }: { fakeProviders?: boolean; sentryDsn?: string } = {},
): NodeJS.ProcessEnv {
  const blanked = Object.fromEntries(BLANKED.map((name) => [name, ""]));
  return {
    ...env,
    ...blanked,
    ...sentryEnv(sentryDsn),
    // The switch on, the Data API's address (the pass-through proxy under
    // /rest/v1) and the stack's key A as the site's signing key.
    ...dataPathEnv(env),
    // The stack's public set, which the prebuild writes and the app serves
    // (it refuses a signing key without it).
    ...servedKeySetEnv(env),
    MW_BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    MW_BETTER_AUTH_DATABASE_URL: betterAuthAddress(env),
    MW_SIGN_IN_EMAIL: "capture",
    MW_SITE_URL: origin,
    // Today's Supabase variables still name a project; with the switch on
    // only the photo addresses read it (stage 6 moves them). A closed
    // loopback port: nothing here ever reaches a real project.
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "placeholder-not-a-key",
    NEXT_TELEMETRY_DISABLED: "1",
    // Google and LINE offered, with made-up pairs, when the test fakes them
    // (step 4.7). The fake itself is switched on only at `next start`.
    ...(fakeProviders ? FAKE_PROVIDER_ENV : {}),
  };
}

/**
 * `npm run build -w @mango/<app>` (its prebuild included), or throws. Never
 * synchronous: Moto Mangos prerenders with data, through the pass-through
 * proxy, which runs in this same process and must go on answering.
 */
export async function buildApp(app: BuiltAppName, env: NodeJS.ProcessEnv): Promise<void> {
  const child = spawn("npm", ["run", "build", "-w", `@mango/${app}`], {
    cwd: REPO,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
  });
  let out = "";
  child.stdout?.on("data", (d) => (out += String(d)));
  child.stderr?.on("data", (d) => (out += String(d)));
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });
  if (code !== 0) throw new Error(`the ${app} build failed:\n${out.slice(-4000)}`);
}

/**
 * PostgREST under /rest/v1 on the stack's proxy port (MW_STACK_PROXY_PORT),
 * as Neon's Data API serves it, with every request sent on unchanged: the
 * app's own token reaches PostgREST as the app signed it. Anything outside
 * /rest/v1 answers 404.
 */
export function startPassThroughProxy(
  env: NodeJS.ProcessEnv = process.env,
): Promise<http.Server> {
  const s = newStack(env);
  const target = new URL(s.restUrl);
  const server = http.createServer((req, res) => {
    const path = req.url ?? "/";
    if (!path.startsWith("/rest/v1/") && path !== "/rest/v1") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: "MW_NEW_STACK" }));
      return;
    }
    const headers: http.OutgoingHttpHeaders = { ...req.headers, host: target.host };
    delete headers.connection;
    delete headers["keep-alive"];
    const upstream = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        agent: false,
        method: req.method,
        path: path.slice("/rest/v1".length) || "/",
        headers,
      },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on("error", () => {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: "MW_PROXY" }));
    });
    req.pipe(upstream);
  });
  server.keepAliveTimeout = 0;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(s.proxyPort, "127.0.0.1", () => resolve(server));
  });
}

/**
 * The origin a built app is served on, and its MW_SITE_URL: `localhost`,
 * loopback only. Not `--hostname 127.0.0.1`: with an address there, Next
 * 16.4.5's `next start` sends Moto Mangos' language rewrite (/ to /en, in
 * proxy.ts) through the proxy again, which answers /en with its 308 to /, so
 * every page of the default language loops (seen with the switch off too).
 */
export const servedOrigin = (port: number) => `http://localhost:${port}`;

/** One email the built app's capturing transport kept. */
export type BuiltAppMail = {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  url: string;
};

export type RunningApp = {
  app: BuiltAppName;
  origin: string;
  /** Every email the app has kept so far, oldest first. */
  readMail(): BuiltAppMail[];
  /** The server's output so far (for a failure's message). */
  output(): string;
  stop(): Promise<void>;
};

async function waitForServer(origin: string, child: ChildProcess, out: () => string) {
  const start = Date.now();
  for (;;) {
    if (child.exitCode !== null)
      throw new Error(`next start exited (${child.exitCode}):\n${out().slice(-3000)}`);
    try {
      await fetch(`${origin}/robots.txt`, { redirect: "manual" });
      return;
    } catch {
      if (Date.now() - start > 120_000)
        throw new Error(`${origin} never answered:\n${out().slice(-3000)}`);
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}

/**
 * `next start` for an app already built with builtAppEnv(origin): served on
 * localhost:<port> (servedOrigin()), its captured mail relayed to a file of its own (or
 * `mailFile`).
 */
export async function startBuiltApp(
  app: BuiltAppName,
  port: number,
  env: NodeJS.ProcessEnv,
  mailFile?: string,
  echo?: (chunk: string) => void,
  {
    fakeProviders = false,
    pretendDrive,
    more = {},
  }: {
    fakeProviders?: boolean;
    /** The pretend Drive, with its state in this file. Not with fakeProviders: both answer Google's token address. */
    pretendDrive?: string;
    /** Made-up settings for this start only (FILES_*), over `env`. */
    more?: Record<string, string>;
  } = {},
): Promise<RunningApp> {
  const origin = servedOrigin(port);
  if (fakeProviders && pretendDrive)
    throw new Error("fakeProviders and pretendDrive both answer Google's token address: one per app");
  if (env.MW_SITE_URL !== origin)
    throw new Error(`${app}: built for ${env.MW_SITE_URL}, served on ${origin}`);
  const dir = mailFile ? null : mkdtempSync(join(tmpdir(), `mw-built-${app}-`));
  const file = mailFile ?? join(dir!, "mail.jsonl");
  const preloads = [
    MAIL_PRELOAD,
    ...(fakeProviders ? [PROVIDERS_PRELOAD] : []),
    ...(pretendDrive ? [PRETEND_DRIVE_PRELOAD] : []),
  ].map(
    (file) => `--import=${pathToFileURL(file).href}`,
  );
  let log = "";
  const child = spawn(
    process.execPath,
    [NEXT, "start", "--port", String(port), "--hostname", "localhost"],
    {
      cwd: join(REPO, "apps", app),
      env: {
        ...env,
        MW_BUILT_APP_MAIL_FILE: file,
        ...more,
        ...(fakeProviders && { MW_BUILT_APP_FAKE_PROVIDERS: "1" }),
        ...(pretendDrive && { MW_BUILT_APP_PRETEND_DRIVE: "1", MW_PRETEND_DRIVE_FILE: pretendDrive }),
        NODE_OPTIONS: [env.NODE_OPTIONS, ...preloads].filter(Boolean).join(" "),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const take = (d: unknown) => {
    log += String(d);
    echo?.(String(d));
  };
  child.stdout?.on("data", take);
  child.stderr?.on("data", take);
  try {
    await waitForServer(origin, child, () => log);
  } catch (e) {
    child.kill();
    throw e;
  }
  return {
    app,
    origin,
    readMail: () =>
      existsSync(file)
        ? readFileSync(file, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as BuiltAppMail)
        : [],
    output: () => log,
    stop: async () => {
      if (child.exitCode === null) {
        const exited = new Promise((r) => child.once("exit", r));
        child.kill();
        await exited;
      }
      if (dir) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** A free loopback port (for a test that names none). */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

/** Builds (unless `build` is false) and serves one app on `port`. */
export async function bringUpApp(
  app: BuiltAppName,
  port: number,
  {
    build = true,
    env = process.env,
    mailFile,
    echo,
    fakeProviders = false,
    sentryDsn,
    more,
  }: {
    build?: boolean;
    /** Google and LINE offered and faked (built-app-providers.mjs; step 4.7). */
    fakeProviders?: boolean;
    /** A Sentry collector on 127.0.0.1 (sentryEnv()); without it Sentry is off. */
    sentryDsn?: string;
    env?: NodeJS.ProcessEnv;
    /** Made-up settings for `next start` only, over the rest. */
    more?: Record<string, string>;
    mailFile?: string;
    /** Each piece of the server's output, as it comes (the CLI prints it). */
    echo?: (chunk: string) => void;
  } = {},
): Promise<RunningApp> {
  const appEnv = builtAppEnv(servedOrigin(port), env, { fakeProviders, sentryDsn });
  if (build) await buildApp(app, appEnv);
  return startBuiltApp(app, port, appEnv, mailFile, echo, { fakeProviders, more });
}
