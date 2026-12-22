/**
 * The login page after a sign-out that could not be confirmed: the person
 * stays on it and reads the message, in their language. Neither the page nor
 * the proxy looks at who is signed in there, so a cookie that is still there
 * doesn't send them back in.
 */
import { NextRequest } from "next/server";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { customerLocales } from "@/i18n/config";

const url = vi.hoisted(() => ({ search: "" }));
const refreshSession = vi.hoisted(() => vi.fn());
const redirect = vi.hoisted(() => vi.fn());

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect,
  useSearchParams: () => new URLSearchParams(url.search),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async ({ locale, namespace }: Record<string, string>) =>
    createTranslator({
      locale,
      messages: await messagesOf(locale),
      namespace: namespace as never,
    }),
}));
vi.mock("@/lib/auth/providers", async (original) => ({
  ...(await original<object>()),
  enabledProviders: () => [],
}));
vi.mock("@mango/db/auth/browser", () => ({}));
vi.mock("@mango/db/auth/proxy", () => ({ refreshSession }));

const { default: LoginPage } = await import("./page");
const { proxy } = await import("../../../../proxy");

type Messages = { Login: Record<string, string> };
async function messagesOf(locale: string): Promise<Messages> {
  return (await import(`../../../../messages/${locale}.json`)).default;
}

const page = async (locale: string) =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={await messagesOf(locale)}
      timeZone="UTC"
    >
      {await LoginPage({ params: Promise.resolve({ locale }) } as never)}
    </NextIntlClientProvider>,
  );

const MESSAGE =
  "You&#x27;re signed out on this device, but we couldn&#x27;t confirm it on our side. If you think someone else has used your account, contact us.";

beforeEach(() => {
  url.search = "?error=signout";
  refreshSession.mockReset();
  redirect.mockReset();
});

describe("/login?error=signout", () => {
  it("the message, whatever cookie is still there, and no way back in", async () => {
    const passed = await proxy(
      new NextRequest("https://site.test/login?error=signout", {
        headers: {
          cookie: "sb-test-auth-token=v; moto-mangos.session_token=v",
        },
      }),
    );
    expect(passed.headers.get("location")).toBeNull();
    expect(refreshSession).not.toHaveBeenCalled();
    const html = await page("en");
    expect(html).toContain(MESSAGE);
    expect(html).toContain('role="alert"');
    expect(redirect).not.toHaveBeenCalled();
  });

  it("every language has its own words for it", async () => {
    const said = await Promise.all(
      customerLocales.map(
        async (l) => (await messagesOf(l)).Login.errorSignout,
      ),
    );
    expect(said.every(Boolean)).toBe(true);
    expect(new Set(said).size).toBe(customerLocales.length);
  });

  it("no error, or one it doesn't know: no message", async () => {
    for (const search of ["", "?error=other"]) {
      url.search = search;
      expect(await page("en")).not.toContain('role="alert"');
    }
  });
});
