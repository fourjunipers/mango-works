/**
 * The built apps' Sentry address (testing/built-app.mts): blank unless a
 * test asks for its own collector, which must be on 127.0.0.1, so no built
 * app under test can report to a real Sentry project.
 */
import { expect, it } from "vitest";
import { sentryEnv } from "./built-app.mts";

const dsn = (host: string) => `http://${"0".repeat(32)}@${host}/1`;

it("blank by default", () => {
  expect(sentryEnv()).toEqual({ NEXT_PUBLIC_SENTRY_DSN: "" });
});

it("a collector on 127.0.0.1 is passed on", () => {
  expect(sentryEnv(dsn("127.0.0.1:25610"))).toEqual({ NEXT_PUBLIC_SENTRY_DSN: dsn("127.0.0.1:25610") });
});

it.each(["o1.ingest.sentry.io", "127.0.0.1.example.test", "localhost:25610"])("%s is refused", (host) => {
  expect(() => sentryEnv(dsn(host))).toThrow("127.0.0.1");
});
