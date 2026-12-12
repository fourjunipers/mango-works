import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// Neon step 4.7: sign-in in a browser against the app built and served with
// the switch on (NEXT_PUBLIC_MW_SIGN_IN=better-auth), against the local new
// stack, Google and LINE faked inside next start. The web server is step
// 5.2's set-up (packages/db/testing/built-app-up.mts, --fake-providers): a
// production build, then next start on localhost. The stack must be up with
// the baseline and every migration loaded, and MW_STACK_* set as for its
// tests. npm run test:e2e:built -w @mango/marketplace.
const port = Number(process.env.E2E_BUILT_PORT ?? 56337);
const origin = `http://localhost:${port}`;
// Where the built app's kept sign-in mail is relayed (one file per app);
// the same path in every worker.
process.env.MW_BUILT_APP_MAIL_DIR ??= join(tmpdir(), `mw-e2e-built-marketplace-${port}`);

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
  },
  webServer: {
    command: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON packages/db/testing/built-app-up.mts marketplace=${port} --fake-providers`,
    cwd: join(__dirname, "..", ".."),
    url: `${origin}/robots.txt`,
    reuseExistingServer: false,
    // A production build comes first.
    timeout: 900_000,
    stdout: "ignore",
    stderr: "pipe",
    env: { MW_BUILT_APP_MAIL_DIR: process.env.MW_BUILT_APP_MAIL_DIR },
  },
});
