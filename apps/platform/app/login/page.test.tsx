/**
 * The login page after a sign-out that could not be confirmed: the person
 * stays on it and reads what is true of this device. With no session left,
 * that they are signed out here; with one, that they may still be signed in,
 * and a button to sign out again. Any other visit while signed in goes on as
 * before.
 */
import { NextRequest } from "next/server";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import th from "@/messages/th.json";

const session = vi.hoisted(() => ({
  user: null as null | { id: string; email: string },
  read: null as null | (() => Promise<unknown>),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  useRouter: () => ({ replace: () => {}, refresh: () => {} }),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale: "en",
      messages: en,
      namespace: namespace as never,
    }),
}));
vi.mock("@/lib/session", () => ({
  getUser: async () => (session.read ? session.read() : session.user),
}));
vi.mock("@/lib/auth/providers", () => ({ enabledProviders: () => [] }));
vi.mock("@mango/db/auth/browser", () => ({}));
vi.mock("@mango/db/auth/proxy", async () => {
  const { NextResponse } = await import("next/server");
  return {
    refreshSession: async () => ({
      response: NextResponse.next(),
      signedIn: !!session.user,
      refresh: null,
    }),
  };
});

const { default: LoginPage } = await import("./page");
const { proxy } = await import("../../proxy");

const page = async (query: Record<string, string>) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {await LoginPage({
        params: Promise.resolve({}),
        searchParams: Promise.resolve(query),
      } as never)}
    </NextIntlClientProvider>,
  );

const MESSAGE =
  "You&#x27;re signed out on this device, but we couldn&#x27;t confirm it on our side. If you think someone else has used your account, contact us.";

beforeEach(() => {
  session.user = null;
  session.read = null;
});

const STILL =
  "You may still be signed in on this device. Please sign out again.";
const passedOn = async () =>
  (
    await proxy(new NextRequest("https://site.test/login?error=signout"))
  ).headers.get("location");

describe("/login?error=signout", () => {
  it("no session left: signed out here, with the form to sign in", async () => {
    expect(await passedOn()).toBeNull();
    const html = await page({ error: "signout", next: "/bsr/orders" });
    expect(html).toContain(MESSAGE);
    expect(html).toContain('role="alert"');
    expect(html).toContain('type="password"');
    expect(html).not.toContain(STILL);
    expect(html).not.toContain("/auth/signout");
  });

  it.each([
    ["still a session", async () => ({ id: "u1", email: "a@b.test" })],
    [
      "the session can't be read",
      async () => {
        throw new Error("no answer");
      },
    ],
  ])(
    "%s: says so, with a button to sign out again and no way on to the shop",
    async (_, read) => {
      session.user = { id: "u1", email: "a@b.test" };
      session.read = read;
      expect(await passedOn()).toBeNull();
      const html = await page({ error: "signout", next: "/bsr/orders" });
      expect(html).toContain(STILL);
      expect(html).toContain('role="alert"');
      expect(html).toMatch(
        /<form action="\/auth\/signout" method="post"[^>]*><button[^>]*type="submit"/,
      );
      expect(html).toContain("Sign out</button>");
      expect(html).not.toContain(MESSAGE);
      expect(html).not.toContain('type="password"');
      expect(html).not.toContain("/bsr/orders");
    },
  );
});

/**
 * ?again=1 (a new role needs a sign-in of the last 10 minutes): the form
 * while signed in, with the message of a try that failed. Nothing else in
 * the address does that.
 */
describe("/login?again=1", () => {
  beforeEach(() => {
    session.user = { id: "u1", email: "a@b.test" };
  });

  it("signed in: the form, with no message", async () => {
    const html = await page({ again: "1", next: "/bsr/team" });
    expect(html).toContain('type="password"');
    expect(html).not.toContain('role="alert"');
  });

  it.each([
    ["link", en.Login.errorLink],
    ["signin", en.Login.errorSignin],
  ])("a failed try (%s): the form and why", async (error, message) => {
    const html = await page({ again: "1", error, next: "/bsr/team" });
    expect(html).toContain('type="password"');
    expect(html.replaceAll("&#x27;", "'")).toContain(message);
  });

  it.each(["", "0", "true"])("again=%j is not it: goes on to next", async (again) => {
    await expect(page({ again, next: "/bsr" })).rejects.toThrow("REDIRECT /bsr");
  });
});

describe("as before", () => {
  it.each<Record<string, string>>([
    {},
    { error: "signin" },
    { error: "link" },
    { error: "other" },
  ])("signed in, %j: goes on to next", async (query) => {
    session.user = { id: "u1", email: "a@b.test" };
    await expect(page({ ...query, next: "/bsr" })).rejects.toThrow(
      "REDIRECT /bsr",
    );
  });

  it("signed out, no error: no message", async () => {
    expect(await page({})).not.toContain('role="alert"');
  });
});

it.each(["errorSignout", "stillSignedIn"])(
  "the message (%s) is in both languages",
  (key) => {
    const of = (m: { Login: object }) =>
      (m.Login as Record<string, string>)[key];
    expect(of(en)).toBeTruthy();
    expect(of(th)).toBeTruthy();
    expect(of(th)).not.toBe(of(en));
  },
);
