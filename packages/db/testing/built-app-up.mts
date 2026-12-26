// Brings one or both apps up, built against the local new stack with the
// switch on, and keeps them up until stopped (Ctrl+C or a signal). Step 5.2's
// set-up (testing/built-app.mts); step 4.7's Playwright starts from it
// (docs/platform/new-stack.md, "Built apps against the new stack").
//
//   node packages/db/testing/built-app-up.mts <platform|marketplace>[=<port>] ... [--no-build] [--fake-providers] [--sentry-dsn=<dsn>]
//
// --fake-providers (step 4.7): Google and LINE offered with made-up pairs,
// their token endpoints faked inside `next start` (built-app-providers.mjs).
//
// --sentry-dsn: the apps report errors to a test's own collector, on
// 127.0.0.1 only. Without it Sentry is off.
//
// The stack must be up with the baseline and every migration loaded, and
// MW_STACK_* set as for its tests. Also serves PostgREST under /rest/v1 on
// MW_STACK_PROXY_PORT (as the apps' MW_DATA_API_URL). Default ports: the
// platform 3200, Moto Mangos 3000. Each app's captured sign-in mail is
// relayed to MW_BUILT_APP_MAIL_DIR/<app>.jsonl when that is set (otherwise a
// temporary file). Prints the origins, and each server's own output to
// stderr.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  bringUpApp,
  startPassThroughProxy,
  type BuiltAppName,
  type RunningApp,
} from "./built-app.mts";

const DEFAULT_PORT: Record<BuiltAppName, number> = { platform: 3200, marketplace: 3000 };

const args = process.argv.slice(2);
const build = !args.includes("--no-build");
const fakeProviders = args.includes("--fake-providers");
const SENTRY = "--sentry-dsn=";
const sentryDsn = args.find((a) => a.startsWith(SENTRY))?.slice(SENTRY.length);
const wanted = args.filter(
  (a) => a !== "--no-build" && a !== "--fake-providers" && !a.startsWith(SENTRY),
);
const apps = wanted.map((a) => {
  const [name, port] = a.split("=");
  if (name !== "platform" && name !== "marketplace") {
    console.error(
      "usage: node packages/db/testing/built-app-up.mts <platform|marketplace>[=<port>] ... [--no-build] [--fake-providers] [--sentry-dsn=<dsn>]",
    );
    process.exit(2);
  }
  const n = port === undefined ? DEFAULT_PORT[name] : Number(port);
  if (!Number.isInteger(n) || n <= 0) {
    console.error(`${name}: not a port`);
    process.exit(2);
  }
  return { name: name as BuiltAppName, port: n };
});
if (apps.length === 0) {
  console.error("name an app: platform or marketplace");
  process.exit(2);
}

// The booking pages are open when the test names a secret for them
// (MW_BUILT_APP_BOOKING_SECRET, made up per run; its SHA-256 goes into the
// stack by the test itself).
const booking = process.env.MW_BUILT_APP_BOOKING_SECRET;
// The payment engine is on, with the pretend provider, in the same way
// (MW_BUILT_APP_PAYMENTS_SECRET).
const payments = process.env.MW_BUILT_APP_PAYMENTS_SECRET;
const more: Record<string, string> = {
  ...(booking ? { BOOKING_ENVIRONMENT: "test", BOOKING_DB_SECRET: booking } : {}),
  ...(payments ? { PAYMENTS_ENVIRONMENT: "test", PAYMENTS_DB_SECRET: payments } : {}),
};

const proxy = await startPassThroughProxy();
const running: RunningApp[] = [];
const stop = async () => {
  await Promise.all(running.map((r) => r.stop()));
  proxy.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

const mailDir = process.env.MW_BUILT_APP_MAIL_DIR;
// The relay appends to <dir>/<app>.jsonl and makes no folder.
if (mailDir) mkdirSync(mailDir, { recursive: true });
try {
  // One build at a time.
  for (const { name, port } of apps) {
    running.push(
      await bringUpApp(name, port, {
        build,
        fakeProviders,
        sentryDsn,
        more: name === "platform" ? more : {},
        mailFile: mailDir ? join(mailDir, `${name}.jsonl`) : undefined,
        echo: (chunk) => process.stderr.write(chunk),
      }),
    );
    console.log(`${name}: ${running.at(-1)!.origin}`);
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  await Promise.all(running.map((r) => r.stop()));
  proxy.close();
  process.exit(1);
}
