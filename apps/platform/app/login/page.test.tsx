/**
 * The login page after a sign-out that could not be confirmed: the person
 * stays on it and reads the message, even when a cookie that is still there
 * would count as signed in. Any other visit while signed in goes on as before.
 */
import { NextRequest } from "next/server";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import th from "@/messages/th.json";

const session = vi.hoisted(() => ({
  user: null as null | { id: string; email: string },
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
vi.mock("@/lib/session", () => ({ getUser: async () => session.user }));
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
});

describe("/login?error=signout", () => {
  it.each([
    ["no session left", null],
    [
      "a cookie that still counts as signed in",
      { id: "u1", email: "a@b.test" },
    ],
  ])("%s: the message, and no way back in", async (_, user) => {
    session.user = user;
    const passed = await proxy(
      new NextRequest("https://site.test/login?error=signout"),
    );
    expect(passed.headers.get("location")).toBeNull();
    const html = await page({ error: "signout", next: "/bsr/orders" });
    expect(html).toContain(MESSAGE);
    expect(html).toContain('role="alert"');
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

it("the message is in both languages", () => {
  const of = (m: { Login: object }) =>
    (m.Login as Record<string, string>).errorSignout;
  expect(of(en)).toBeTruthy();
  expect(of(th)).toBeTruthy();
  expect(of(th)).not.toBe(of(en));
});
