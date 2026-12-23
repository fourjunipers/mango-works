/**
 * The address printed in a QR sticker. It is the site's own, from
 * MW_SITE_URL, and never the request's word for it: a printed address can't
 * be changed later. With the setting unset, only this computer's own address
 * (local work and the tests) is used; anywhere else there is no address, and
 * the screens show no sticker.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => ({ headers: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(request.headers),
}));

const { siteOrigin } = await import("./qr");

const SITE = "https://platform.example.test";

beforeEach(() => {
  vi.stubEnv("MW_SITE_URL", "");
  request.headers = {};
});
afterEach(() => vi.unstubAllEnvs());

describe("siteOrigin(): MW_SITE_URL set", () => {
  it("is the setting, whatever the request's headers say", async () => {
    vi.stubEnv("MW_SITE_URL", SITE);
    for (const headers of [
      {},
      { host: "other.example.test" },
      { host: "localhost:3200" },
      {
        host: "platform.example.test",
        "x-forwarded-host": "other.example.test",
      },
      { host: "platform.example.test", "x-forwarded-proto": "http" },
    ]) {
      request.headers = headers as Record<string, string>;
      expect(await siteOrigin(), JSON.stringify(headers)).toBe(SITE);
    }
  });

  it("a trailing slash is dropped", async () => {
    vi.stubEnv("MW_SITE_URL", `${SITE}/`);
    request.headers = { host: "other.example.test" };
    expect(await siteOrigin()).toBe(SITE);
  });

  it.each([
    "not an address",
    `${SITE}/path`,
    "ftp://platform.example.test",
    `${SITE}?x=1`,
  ])(
    "a value that isn't an origin (%s): no address, on localhost too",
    async (value) => {
      vi.stubEnv("MW_SITE_URL", value);
      for (const host of ["platform.example.test", "localhost:3200"]) {
        request.headers = { host };
        expect(await siteOrigin(), host).toBeNull();
      }
    },
  );
});

describe("siteOrigin(): MW_SITE_URL unset", () => {
  it.each(["localhost", "localhost:3300", "127.0.0.1:3200", "[::1]:3200"])(
    "this computer's own address (%s) works with no setting",
    async (host) => {
      request.headers = { host };
      expect(await siteOrigin()).toBe(`http://${host}`);
    },
  );

  it.each([
    "platform.example.test",
    "localhost.example.test",
    "127.0.0.1.example.test",
    "localhost:3200@example.test",
    "192.168.1.20:3200",
    "",
  ])("any other host (%j): no address", async (host) => {
    request.headers = host ? { host } : {};
    expect(await siteOrigin()).toBeNull();
  });

  it("a public host with x-forwarded-host: localhost: no address", async () => {
    request.headers = {
      host: "platform.example.test",
      "x-forwarded-host": "localhost",
      "x-forwarded-proto": "http",
    };
    expect(await siteOrigin()).toBeNull();
  });

  it("the forwarded headers change nothing on localhost", async () => {
    request.headers = {
      host: "localhost:3300",
      "x-forwarded-host": "other.example.test",
      "x-forwarded-proto": "https",
    };
    expect(await siteOrigin()).toBe("http://localhost:3300");
  });
});
