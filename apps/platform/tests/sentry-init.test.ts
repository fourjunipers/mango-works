/**
 * The browser's Sentry.init (instrumentation-client.ts) is given every
 * setting of lib/sentry-options.ts, and is not called with no DSN. The
 * server's is checked with the real SDK in tests/sentry-server.test.ts.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const init = vi.hoisted(() => vi.fn());
vi.mock("@sentry/nextjs", () => ({ init, captureRouterTransitionStart: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  init.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

it("the browser's init gets every privacy setting", async () => {
  const dsn = `http://${"0".repeat(32)}@127.0.0.1:9/1`;
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", dsn);
  await import("../instrumentation-client");
  expect(init).toHaveBeenCalledOnce();
  const given = init.mock.calls[0][0];
  expect(given.dsn).toBe(dsn);
  expect(given.dataCollection).toMatchObject({ userInfo: false, cookies: false, httpBodies: [], urlQueryParams: false });
  const { sentryOptions } = await import("../lib/sentry-options");
  expect(given).toMatchObject(sentryOptions);
  expect(given).not.toHaveProperty("tracesSampleRate");
});

it("no DSN: Sentry is not started", async () => {
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
  await import("../instrumentation-client");
  expect(init).not.toHaveBeenCalled();
});
