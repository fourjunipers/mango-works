/**
 * The page an emailed sign-in link opens: one button and nothing else. Opening
 * it, as a mail scanner or a preview does, asks the sign-in provider nothing
 * and uses nothing up; pressing the button signs in. It is a plain form, so it
 * works with scripts off.
 */
import { createTranslator } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import th from "@/messages/th.json";

const USER = { id: "u1", email: "a@b.test", emailVerified: true };
const completeEmailLink = vi.hoisted(() => vi.fn());
const words = vi.hoisted((): { locale: "en" | "th" } => ({ locale: "en" }));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale: words.locale,
      messages: { en, th }[words.locale],
      namespace: namespace as never,
    }),
}));
vi.mock("@mango/db/auth/server", () => ({ completeEmailLink }));

const { default: ConfirmPage, metadata } = await import("./page");
const { finishEmailLink } = await import("./actions");

const open = async (query: Record<string, string | string[]>) =>
  renderToStaticMarkup(
    await ConfirmPage({ searchParams: Promise.resolve(query) } as never),
  );
/** The form's fields, as the browser sends them. */
function fields(html: string) {
  const form = new FormData();
  for (const [, name, value] of html.matchAll(
    /<input type="hidden" name="([^"]+)" value="([^"]*)"/g,
  ))
    form.append(name, value.replaceAll("&amp;", "&"));
  return form;
}
const press = async (query: Record<string, string>) =>
  finishEmailLink(fields(await open(query))).then(
    () => "stayed",
    (e: Error) => e.message.replace("REDIRECT ", ""),
  );

beforeEach(() => {
  completeEmailLink.mockReset();
  completeEmailLink.mockResolvedValue({ ok: true, user: USER });
  words.locale = "en";
});
afterEach(() => vi.unstubAllEnvs());

/** Every shape a link takes, and what the provider is then asked with. */
const LINKS: [string, Record<string, string>][] = [
  ["a token hash", { token_hash: "abc", type: "email" }],
  ["a code", { code: "c0de" }],
  ["a token", { token: "t0k" }],
  ["an error of the provider's", { error: "access_denied" }],
  ["nothing at all", {}],
];

describe("opening the link", () => {
  it.each(LINKS)("%s: the button, and nothing asked, however often", async (_, link) => {
    for (let i = 0; i < 3; i++) {
      const html = await open({ ...link, next: "/account" });
      expect(html).toContain('<button type="submit"');
      expect(html).toContain("Sign in");
    }
    expect(completeEmailLink).not.toHaveBeenCalled();
  });

  it.each([["en", en], ["th", th]] as const)("the words in %s", async (locale, messages) => {
    words.locale = locale;
    const html = await open({ token: "t", next: "/bsr" });
    for (const key of ["confirmTitle", "confirmIntro", "confirmButton"] as const)
      expect(html).toContain(messages.Login[key]);
  });

  it("search engines leave it out", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});

describe("pressing the button", () => {
  it.each(LINKS.slice(0, 3))("%s: signs in with it and goes on to next", async (_, link) => {
    expect(await press({ ...link, next: "/account?a=1&b=2" })).toBe("/account?a=1&b=2");
    expect(completeEmailLink).toHaveBeenCalledTimes(1);
    expect(Object.fromEntries(completeEmailLink.mock.calls[0][0])).toEqual(link);
  });

  it("never to another site, also with a form filled in by hand", async () => {
    expect(await press({ token: "t", next: "//evil.example.test" })).toBe("/");
    const form = new FormData();
    form.set("token", "t");
    form.set("next", "https://evil.example.test");
    await expect(finishEmailLink(form)).rejects.toThrow("REDIRECT /");
    form.set("next", new File(["x"], "next"));
    await expect(finishEmailLink(form)).rejects.toThrow("REDIRECT /");
  });

  it("a link that doesn't work: back to the login page, with the reason", async () => {
    completeEmailLink.mockResolvedValue({ ok: false, user: null });
    expect(await press({ token: "t", next: "/account" })).toBe(
      "/login?error=link&next=%2Faccount",
    );
  });

  it("signing in again stays that when the link doesn't work", async () => {
    completeEmailLink.mockResolvedValue({ ok: false, user: null });
    expect(await press({ token: "t", next: "/bsr/team", again: "1" })).toBe(
      "/login?error=link&next=%2Fbsr%2Fteam&again=1",
    );
  });
});
