/**
 * Signing out: / once the session is known to be over. When it isn't, the
 * login page with its message, in the person's language: the one of the page
 * they signed out on (a customer page's address holds it, and its form says
 * it), else the shop side's language cookie. Only a language on the app's
 * list counts.
 */
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SignOutButton } from "@/components/sign-out-button";
import { customerLocales } from "@/i18n/config";

const signOut = vi.hoisted(() => vi.fn());
vi.mock("@mango/db/auth/server", () => ({ signOut }));

const { POST } = await import("./route");

const post = (form?: Record<string, string>, cookie = "") =>
  POST(
    new NextRequest("https://site.test/auth/signout", {
      method: "POST",
      headers: { cookie },
      body: form && new URLSearchParams(form),
    }),
  );

beforeEach(() => signOut.mockReset());

describe("signed out", () => {
  it.each<[Record<string, string> | undefined, string]>([
    [undefined, ""],
    [{ locale: "ja" }, "locale=th"],
  ])("to /, with GET (form %j, cookie %j)", async (form, cookie) => {
    signOut.mockResolvedValue({ ok: true });
    const response = await post(form, cookie);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://site.test/");
    expect(signOut).toHaveBeenCalledOnce();
  });
});

describe("not confirmed: the login page says so, in the person's language", () => {
  beforeEach(() => signOut.mockResolvedValue({ ok: false }));

  const to = async (...sent: Parameters<typeof post>) => {
    const response = await post(...sent);
    expect(response.status).toBe(303);
    return response.headers.get("location");
  };
  const login = (prefix: string) =>
    `https://site.test${prefix}/login?error=signout`;

  it.each(customerLocales)("from a customer page in %s", async (locale) => {
    expect(await to({ locale })).toBe(
      login(locale === "en" ? "" : `/${locale}`),
    );
  });

  it("the page's language comes before the cookie's", async () => {
    expect(await to({ locale: "en" }, "locale=th")).toBe(login(""));
  });

  it("from the shop side: its language cookie", async () => {
    expect(await to({}, "locale=th")).toBe(login("/th"));
    expect(await to(undefined, "locale=th")).toBe(login("/th"));
    expect(await to(undefined, "locale=en")).toBe(login(""));
  });

  it.each(["xx", "", "TH", "/example.test", "../th", "th/account", "toString"])(
    "a language that isn't on the list (%j) is not used",
    async (locale) => {
      expect(await to({ locale })).toBe(login(""));
      expect(await to(undefined, `locale=${locale}`)).toBe(login(""));
    },
  );

  it("nothing says which: English", async () => {
    expect(await to()).toBe(login(""));
  });
});

describe("the sign-out form", () => {
  it("says the page's language when it is given one, else nothing", () => {
    expect(renderToStaticMarkup(<SignOutButton locale="ja" />)).toContain(
      '<input type="hidden" name="locale" value="ja"/>',
    );
    expect(renderToStaticMarkup(<SignOutButton />)).not.toContain("<input");
  });
});
