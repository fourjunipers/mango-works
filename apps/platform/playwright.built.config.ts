import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// Neon step 4.7: sign-in in a browser against the app built and served with
// the switch on (NEXT_PUBLIC_MW_SIGN_IN=better-auth), against the local new
// stack, Google and LINE faked inside next start. The web server is step
// 5.2's set-up (packages/db/testing/built-app-up.mts, --fake-providers): a
// production build, then next start on localhost. The stack must be up with
// the baseline and every migration loaded, and MW_STACK_* set as for its
// tests. npm run test:e2e:built -w @mango/platform.
const port = Number(process.env.E2E_BUILT_PORT ?? 56336);
const origin = `http://localhost:${port}`;
// Where the built app's kept sign-in mail is relayed (one file per app);
// the same path in every worker.
process.env.MW_BUILT_APP_MAIL_DIR ??= join(tmpdir(), `mw-e2e-built-platform-${port}`);
// Opens the shops' booking pages in the built app; booking-page.spec.ts puts
// its hash into the stack. Made up per run, the same in every worker.
process.env.MW_BUILT_APP_BOOKING_SECRET ??= randomBytes(32).toString("hex");
// sentry.spec.ts keeps what the app would send to Sentry, on this port of
// 127.0.0.1 (below Linux's range for outgoing connections). The address is
// built into the app; the other specs run with nothing listening there. Its
// key is made up here, and is no key.
process.env.E2E_BUILT_COLLECTOR_PORT ??= "25610";
// The agreement by link shows only with its server secret: made up anew each
// time, the same in every worker. agreement-link.spec.ts puts its hash into
// the database.
process.env.AGREEMENT_DB_SECRET ??= randomBytes(32).toString("hex");
const sentryDsn = `http://${"0".repeat(32)}@127.0.0.1:${process.env.E2E_BUILT_COLLECTOR_PORT}/1`;

// The payment engine is switched on, with the pretend provider and a secret made
// for this run: order-payments.spec.ts puts its hash into the stack. No other
// shop has a payment account, so nothing of it shows there.
process.env.E2E_BUILT_PAYMENTS_SECRET ??= randomBytes(32).toString("hex");

export default defineConfig({
  testDir: "./e2e-built",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  timeout: 60_000,
  use: {
    baseURL: origin,
    ...devices["Desktop Chrome"],
    trace: "retain-on-failure",
    // Once the app's service worker has taken over a page, a request can pass
    // page.route() unseen (3 of 45 tries, 23 Dec 2026): a test that changes
    // or blocks a request would then let it through.
    serviceWorkers: "block",
  },
  webServer: {
    command: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON packages/db/testing/built-app-up.mts platform=${port} --fake-providers --sentry-dsn=${sentryDsn}`,
    cwd: join(__dirname, "..", ".."),
    url: `${origin}/robots.txt`,
    reuseExistingServer: false,
    // A production build comes first.
    timeout: 900_000,
    stdout: "ignore",
    stderr: "pipe",
    env: {
      MW_BUILT_APP_MAIL_DIR: process.env.MW_BUILT_APP_MAIL_DIR,
      MW_BUILT_APP_PAYMENTS_SECRET: process.env.E2E_BUILT_PAYMENTS_SECRET,
      MW_BUILT_APP_BOOKING_SECRET: process.env.MW_BUILT_APP_BOOKING_SECRET,
    },
  },
});
