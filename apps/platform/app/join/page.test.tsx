/**
 * The invitation page as the server draws it: every state in English and
 * Thai, every way back to /join, and what a signed-out person must not see
 * (the shop's name; the database is not even asked). The buttons are off in
 * the server's page: the browser turns them on once the token is kept
 * (e2e-built/join.spec.ts).
 */
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import th from "@/messages/th.json";

type Locale = "en" | "th";
const messages = { en, th };
const state = vi.hoisted(() => ({
  locale: "en" as "en" | "th",
  user: null as null | { id: string; email?: string },
  read: null as null | (() => Promise<unknown>),
  jar: new Map<string, string>(),
  answer: { data: null as unknown, error: null as null | { code: string; message: string } },
  calls: [] as [string, Record<string, unknown>, unknown[]][],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) => {
      const value = state.jar.get(name);
      return value === undefined ? undefined : { name, value };
    },
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  useRouter: () => ({ replace: () => {}, refresh: () => {} }),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace?: string) =>
    createTranslator({
      locale: state.locale,
      messages: messages[state.locale] as typeof en,
      namespace: namespace as never,
    }),
}));
vi.mock("@/lib/session", () => ({
  getUser: async () => (state.read ? state.read() : state.user),
}));
vi.mock("@/lib/auth/providers", async (real) => ({
  ...(await real<object>()),
  enabledProviders: () => ["line", "google"],
}));
vi.mock("@mango/db/auth/browser", () => ({}));
vi.mock("./actions", () => ({ keepLink: async () => ({}), joinShop: async () => ({}) }));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    rpc: async (name: string, args: Record<string, unknown>, ...more: unknown[]) => {
      state.calls.push([name, args, more]);
      return state.answer;
    },
  }),
}));
vi.mock("@mango/db/auth/proxy", async () => {
  const { NextResponse } = await import("next/server");
  return {
    refreshSession: async () => ({ response: NextResponse.next(), signedIn: false, refresh: null }),
  };
});

const { default: JoinPage } = await import("./page");
const { proxy } = await import("../../proxy");

const ID = "a0000000-0000-4000-8000-000000000001";
const INVITATION = "b0000000-0000-4000-8000-000000000002";
const token = randomBytes(32).toString("hex");
const SHOP = "Happy Bikes";
const open = (more: object = {}) => ({
  state: "open", user_id: ID, you: "Somchai", invitation_id: INVITATION, shop: SHOP,
  role: "staff", last_day: "2026-12-28", ...more,
});

/** The page's text as a person reads it, and its HTML. */
async function page(query: Record<string, string> = {}, locale: Locale = "en") {
  state.locale = locale;
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={messages[locale]} timeZone="UTC">
      {await JoinPage({
        params: Promise.resolve({}),
        searchParams: Promise.resolve(query),
      } as never)}
    </NextIntlClientProvider>,
  );
  expect(html.includes(token), "the token is in the page").toBe(false);
  const text = html
    .replace(/<noscript>.*?<\/noscript>/g, "")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");
  return { html, text };
}
const signedIn = (data: unknown) => {
  state.user = { id: ID };
  state.answer = { data, error: null };
};
const both = ["en", "th"] as const;
const hasForm = (html: string) => html.includes('type="password"');

beforeEach(() => {
  state.user = null;
  state.read = null;
  state.jar = new Map([["mw-join-token", token]]);
  state.answer = { data: null, error: null };
  state.calls = [];
});

describe("signed out", () => {
  it.each(both)("%s: sign in first; no shop, and the database is not asked", async (locale) => {
    const { html, text } = await page({}, locale);
    const t = messages[locale];
    expect(text).toContain(t.Join.signInFirst);
    expect(text).toContain(t.Join.sameWay);
    expect(text).toContain(t.Login.line);
    expect(text).toContain(t.Login.google);
    expect(hasForm(html)).toBe(true);
    expect(html).not.toContain('role="alert"');
    expect(state.calls).toEqual([]);
  });

  it("the buttons are off until the browser has kept the token", async () => {
    const { html } = await page();
    const off = html.match(/<fieldset[^>]*disabled=""[^>]*>([\s\S]*)<\/fieldset>/);
    expect(off).not.toBeNull();
    expect(off![1]).toContain('type="password"');
    expect(off![1]).toContain("Continue with LINE");
  });

  it.each(both)("%s: without JavaScript, says to turn it on", async (locale) => {
    const { html } = await page({}, locale);
    expect(html).toContain(`<noscript>`);
    expect(html.match(/<noscript>(.*?)<\/noscript>/)![1]).toContain(messages[locale].Join.turnOnJavaScript);
  });

  it("anyone may open /join, and only /join", async () => {
    const asks = async (path: string) =>
      (await proxy(new NextRequest(`https://site.test${path}`))).headers.get("location");
    expect(await asks("/join")).toBeNull();
    expect(await asks("/join?error=signin")).toBeNull();
    // Let through as every public path's children are; the shop's own pages
    // then ask for a sign-in (e2e-built/join.spec.ts).
    expect(await asks("/join/anything")).toBeNull();
    expect(await asks("/joiner")).toBe("https://site.test/login?next=%2Fjoiner");
    expect(await asks("/bsr/join")).toBe("https://site.test/login?next=%2Fbsr%2Fjoin");
  });
});

describe("every way back to /join", () => {
  it.each(both)("%s, error=signin: the one line for every reason, with the buttons", async (locale) => {
    const { html, text } = await page({ error: "signin" }, locale);
    expect(text).toContain(messages[locale].Join.errorSignin);
    expect(html).toContain('role="alert"');
    expect(hasForm(html)).toBe(true);
    // Not twice: the line says "the same way as before" itself.
    expect(text).not.toContain(messages[locale].Join.sameWay);
  });

  it("error=signin while signed in: the invitation, no error", async () => {
    signedIn(open());
    const { html, text } = await page({ error: "signin" });
    expect(text).toContain(`Join ${SHOP} as Staff`);
    expect(html).not.toContain('role="alert"');
  });

  it("switch=1: the sign-in buttons, no message", async () => {
    const { html, text } = await page({ switch: "1" });
    expect(text).toContain(en.Join.signInFirst);
    expect(html).not.toContain('role="alert"');
    expect(hasForm(html)).toBe(true);
  });

  it.each(both)("%s, error=signout, no session left: today's words, and the buttons", async (locale) => {
    const { html, text } = await page({ error: "signout" }, locale);
    expect(text).toContain(messages[locale].Login.errorSignout);
    expect(hasForm(html)).toBe(true);
  });

  it.each([
    ["still a session", async () => ({ id: ID })],
    ["the session can't be read", async () => Promise.reject(new Error("no answer"))],
  ])("error=signout, %s: only sign out again, which comes back here", async (_, read) => {
    state.read = read;
    const { html, text } = await page({ error: "signout" });
    expect(text).toContain(en.Login.stillSignedIn);
    expect(html).toMatch(/<form action="\/auth\/signout" method="post"/);
    expect(html).toMatch(/<input type="hidden" name="then" value="join"/);
    expect(hasForm(html)).toBe(false);
    expect(text).not.toContain(SHOP);
    expect(state.calls).toEqual([]);
    // It works at once: nothing waits for the browser's part.
    expect(html).not.toContain("<fieldset");
  });

  it("any other error is ignored", async () => {
    expect((await page({ error: "other" })).html).not.toContain('role="alert"');
  });
});

describe("signed in", () => {
  it.each([
    ["en", `Join ${SHOP} as Staff`, "You're signed in as Somchai."],
    ["th", `เข้าร่วม ${SHOP} ในตำแหน่งพนักงาน`, "คุณเข้าสู่ระบบในชื่อ Somchai"],
  ] as const)("%s: the shop, the role and who they are", async (locale, title, who) => {
    signedIn(open());
    const { html, text } = await page({}, locale);
    expect(text).toContain(title);
    expect(text).toContain(who);
    expect(text).toContain(messages[locale].Join.join);
    expect(text).toContain(messages[locale].Join.useAnother);
    // What the Join form sends back: this invitation, for this person.
    expect(html).toContain(`name="invitation" value="${INVITATION}"`);
    expect(html).toContain(`name="user" value="${ID}"`);
    // "Use another account" is a fixed choice, never an address.
    expect(html).toMatch(/<input type="hidden" name="then" value="join"/);
    expect(hasForm(html)).toBe(false);
  });

  it.each(["owner", "manager", "staff", "mechanic", "driver"] as const)("the role %s in both languages", async (role) => {
    signedIn(open({ role }));
    for (const locale of both) expect((await page({}, locale)).text).toContain(messages[locale].Roles[role]);
  });

  it.each(both)("%s: no name and no email", async (locale) => {
    signedIn(open({ you: null }));
    expect((await page({}, locale)).text).toContain(messages[locale].Join.signedInNoName);
  });

  it("asks once, by the function's own name, with the cookie's token and no GET", async () => {
    signedIn(open());
    await page();
    expect(state.calls).toHaveLength(1);
    const [name, args, more] = state.calls[0];
    expect(name).toBe("check_team_invitation");
    expect(Object.keys(args)).toEqual(["p_token"]);
    expect(args.p_token === token).toBe(true);
    expect(more).toEqual([]);
  });

  it.each([
    ["expired", "expired"],
    ["used", "used"],
    ["withdrawn", "noLonger"],
    ["dead", "noLonger"],
    ["not_found", "noLonger"],
  ] as const)("%s: its words in both languages, no Join and no shop", async (what, key) => {
    signedIn({ state: what, user_id: ID, you: "Somchai" });
    for (const locale of both) {
      const { html, text } = await page({}, locale);
      expect(text).toContain(messages[locale].Join[key]);
      expect(html).not.toContain('name="invitation"');
      expect(text).not.toContain(SHOP);
    }
  });

  it.each(both)("%s: already in the shop: Open, or another account", async (locale) => {
    signedIn({ state: "already_member", user_id: ID, you: "Somchai", shop: SHOP, slug: "happy" });
    const { html, text } = await page({}, locale);
    expect(text).toContain(SHOP);
    expect(text).toContain(messages[locale].Join.alreadyMember);
    expect(html).toMatch(/<a[^>]*href="\/happy"/);
    expect(text).toContain(messages[locale].Join.useAnother);
    expect(html).not.toContain('name="invitation"');
  });

  it.each(both)("%s, not_allowed: the session is gone, sign in again on the page", async (locale) => {
    signedIn({ state: "not_allowed" });
    const { html, text } = await page({}, locale);
    expect(text).toContain(messages[locale].Team.errorSignInAgain);
    expect(hasForm(html)).toBe(true);
  });

  it.each([
    ["55P03", "lock timeout", "errorGeneric"],
    ["57014", "statement timeout", "errorGeneric"],
    ["", "fetch failed", "errorGeneric"],
    ["42501", "permission denied for function check_team_invitation", "errorNotAllowed"],
  ] as const)("the database answers %s (%s): its words, with Try again", async (code, message, key) => {
    state.user = { id: ID };
    state.answer = { data: null, error: { code, message } };
    for (const locale of both) {
      const { html, text } = await page({}, locale);
      expect(text).toContain(messages[locale].Team[key]);
      expect(html).toMatch(/<a[^>]*href="\/join"/);
      expect(text).not.toContain(message);
    }
  });

  it("an answer it can't read is a failure, never an invitation", async () => {
    signedIn({ state: "paused" });
    expect((await page()).text).toContain(en.Team.errorGeneric);
  });

  it("no cookie: the database is not asked, and nothing is said before the browser has looked", async () => {
    state.jar.clear();
    state.user = { id: ID };
    const { text } = await page();
    expect(state.calls).toEqual([]);
    expect(text).toContain(en.Common.loading);
    expect(text).not.toContain(en.Join.openAgain);
  });

  it("a cookie that holds no token is no cookie", async () => {
    state.jar.set("mw-join-token", "cut-short");
    state.user = { id: ID };
    await page();
    expect(state.calls).toEqual([]);
  });
});

it("the words are in both languages, each its own, with no long dash", () => {
  expect(Object.keys(th.Join)).toEqual(Object.keys(en.Join));
  for (const [key, text] of Object.entries(en.Join)) {
    const thai = (th.Join as Record<string, string>)[key];
    expect(thai, key).not.toBe(text);
    expect(`${text}${thai}`, key).not.toMatch(/[\u2013\u2014]/);
  }
});
