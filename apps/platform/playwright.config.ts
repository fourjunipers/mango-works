import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";
import { writeFakeCamera } from "./e2e/fake-camera";

// DEMO_PASSWORD and the Supabase keys come from .env.local locally, from the
// workflow's environment in CI.
if (existsSync(".env.local")) process.loadEnvFile(".env.local");

// E2E_PORT: a worktree with its own server (another worktree may hold 3300).
const port = Number(process.env.E2E_PORT ?? 3300);
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${port}`;

// A deployed preview (PLAYWRIGHT_BASE_URL) is reached over the internet and
// its server functions start cold, so it gets longer waits and fewer workers.
// Local runs and CI keep Playwright's defaults.
const remote = !!process.env.PLAYWRIGHT_BASE_URL;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : "list",
  ...(remote && {
    workers: 2,
    // The longest click-throughs make 40+ requests at about 1.5 s each.
    timeout: 150_000,
    // Also covers waits like "left the login page" after signing in.
    expect: { timeout: 15_000 },
  }),
  use: {
    baseURL,
    trace: "on-first-retry",
    // A stand-in camera, so the QR scan button can be tested: Chromium plays
    // a file showing a QR sticker instead of asking for a real camera.
    launchOptions: {
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        `--use-file-for-fake-video-capture=${writeFakeCamera()}`,
      ],
    },
    ...(remote && { navigationTimeout: 15_000 }),
  },
  // Every staff screen works on a phone and fully on desktop (SPEC › Staff app).
  projects: [
    {
      name: "phone",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 375, height: 812 },
        hasTouch: true,
      },
    },
    {
      name: "desktop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 800 },
      },
    },
  ],
  // Skip the local server when testing a deployed preview via PLAYWRIGHT_BASE_URL.
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        command: `npm run build && npx next start --port ${port}`,
        url: `${baseURL}/login`,
        reuseExistingServer: !process.env.CI,
        timeout: 240_000,
      },
});
