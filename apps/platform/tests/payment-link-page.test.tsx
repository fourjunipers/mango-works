/** The customer's page: what each state shows, what "Pay" sends, and what the way back knows. */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "../messages/en.json";

const SECRET = "0a".repeat(32);
const s = vi.hoisted(() => ({
  engine: { config: { siteUrl: "https://site.test" } } as object | null,
  face: null as object | null, back: null as object | null, pressed: {} as object,
  calls: [] as string[], cookie: undefined as string | undefined, set: [] as unknown[][],
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => (s.cookie ? { value: s.cookie } : undefined), set: (...a: unknown[]) => s.set.push(a) }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`to ${to}`); },
  notFound: () => { throw new Error("404"); },
}));
vi.mock("next-intl/server", () => ({
  getLocale: async () => "en",
  getTranslations: async () => (key: keyof typeof en.PayLink) => en.PayLink[key],
}));
vi.mock("@/lib/payments/visitor", () => ({ payingVisitor: async () => "me" }));
vi.mock("@/lib/payments/engine", () => ({ paymentEngine: () => s.engine }));
vi.mock("@/lib/payments/link", async () => ({
  LINK_PATH: "/pay/link", LINK_BACK: "/pay/link/back",
  isLinkSecret: (x: unknown) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x),
  readLink: async (_e: unknown, _s: unknown, who: unknown) => (s.calls.push(`read by ${who}`), s.face),
  backFromLink: async (_e: unknown, _s: unknown, who: unknown) => (s.calls.push(`back by ${who}`), s.back),
  pressLink: async (_e: unknown, _s: unknown, _l: unknown, who: unknown) => (s.calls.push(`press by ${who}`), s.pressed),
}));
const { default: LinkPage, generateMetadata } = await import("../app/pay/link/[secret]/page");
const { default: BackPage } = await import("../app/pay/link/back/page");
const { payAction } = await import("../app/pay/link/actions");
const { Face } = await import("../app/pay/link/face");

const face = (state: string, more: object = {}) => ({ state, shop: "Sea <b>Bikes", amount: null, currency: "THB", ...more });
const PAY = face("pay", { amount: 105_000 });
/** The page's element is a server component of its own: called here as React would. */
async function shown(page: Promise<React.ReactElement>) {
  const element = await page;
  const inner = element.type === Face ? await Face(element.props as Parameters<typeof Face>[0]) : element;
  return renderToStaticMarkup(<NextIntlClientProvider locale="en" messages={en} timeZone="UTC">{inner}</NextIntlClientProvider>);
}
const linkPage = (query: Record<string, string> = {}) =>
  shown(LinkPage({ params: Promise.resolve({ secret: SECRET }), searchParams: Promise.resolve(query) } as never));
// React puts a script of its own beside a form with a server action.
const text = (html: string) => html.replace(/<script[^]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const press = async (link = SECRET) => {
  const form = new FormData();
  form.set("link", link);
  return payAction(form).catch((e: Error) => e.message);
};

beforeEach(() => Object.assign(s, {
  engine: { config: { siteUrl: "https://site.test" } }, face: PAY, back: null, pressed: {}, calls: [], cookie: undefined, set: [],
}));

describe("the link, opened", () => {
  it("the shop's name, the amount and Pay, and nothing else; opening it presses nothing", async () => {
    expect(text(await linkPage())).toBe("Sea &lt;b&gt;Bikes THB 1,050.00 Pay");
    expect(s.calls).toEqual(["read by me"]);
  });
  it("nothing to pay, over, paid: no Pay", async () => {
    for (const [state, words] of [["nothing", "Nothing to pay."], ["over", "This link has ended. Ask the shop for a new link."], ["paid", "Paid. Thank you."]]) {
      s.face = face(state);
      const html = await linkPage();
      expect(text(html)).toBe(`Sea &lt;b&gt;Bikes ${words}`);
      expect(html).not.toContain("<form");
    }
  });
  it("the bank is at it: the provider is asked, and nobody is told to pay again", async () => {
    s.face = s.back = face("checking");
    const html = await linkPage();
    expect(text(html)).toContain("Please don't pay again. Look again");
    expect(html).not.toContain("<form");
    expect(s.calls).toEqual(["read by me", "back by null"]);
  });
  it("no answer: nothing about money; payments off: not there", async () => {
    s.face = null;
    expect(text(await linkPage())).toBe("This can't be shown right now. Look again");
    s.engine = null;
    await expect(linkPage()).rejects.toThrow("404");
  });
  it("its title names no shop and no amount, and no search engine keeps it", async () => {
    expect(await generateMetadata()).toMatchObject({ title: { absolute: "Payment" }, robots: { index: false } });
  });
  it("the provider's page didn't open: said, and Pay again", async () => {
    expect(text(await linkPage({ try_again: "" }))).toContain("The payment page didn't open. Try again. Pay");
  });
  it("too often: in a minute, and no Pay that is pressed at once; a card page at the counter: in a few minutes", async () => {
    expect(text(await linkPage({ wait: "" }))).toBe("Sea &lt;b&gt;Bikes THB 1,050.00 Try again in a minute. Pay");
    expect(text(await linkPage({ later: "" }))).toBe("Sea &lt;b&gt;Bikes THB 1,050.00 Try again in a few minutes. Pay");
    s.face = { state: "wait", shop: null, amount: null, currency: null };
    expect(text(await linkPage())).toBe("Try again in a minute. Look again");
  });
});

describe("Pay", () => {
  it("to the provider's page; which link it was stays in this browser, for /pay/link alone", async () => {
    s.pressed = { ok: true, address: "https://provider.test/p1" };
    expect(await press()).toBe("to https://provider.test/p1");
    expect(s.set).toEqual([["mw_pay_link", SECRET, { httpOnly: true, sameSite: "lax", secure: true, path: "/pay/link", maxAge: 86_400 }]]);
  });
  it("not to be paid any more, or not opened: back to the link", async () => {
    s.pressed = { ok: false, reason: "look_again" };
    expect(await press()).toBe(`to /pay/link/${SECRET}`);
    s.pressed = { ok: false, reason: "try_again" };
    expect(await press()).toBe(`to /pay/link/${SECRET}?try_again`);
    s.pressed = { ok: false, reason: "wait" };
    expect(await press()).toBe(`to /pay/link/${SECRET}?wait`);
    expect(s.calls).toContain("press by me");
    expect(s.set).toEqual([]);
  });
  it("something else than a link's secret goes nowhere else", async () => {
    expect(await press("//evil.test")).toBe("to /pay/link/back");
    expect(s.calls).toEqual([]);
  });
});

describe("the way back", () => {
  it("in the same browser: the provider is asked", async () => {
    s.cookie = SECRET;
    s.back = face("paid");
    expect(text(await shown(BackPage()))).toBe("Sea &lt;b&gt;Bikes Paid. Thank you.");
    expect(s.calls).toEqual(["back by me"]);
  });
  it("a part was paid: that has arrived, and the rest with Pay", async () => {
    s.cookie = SECRET;
    s.back = { ...PAY, partPaid: true };
    expect(text(await shown(BackPage()))).toBe("Sea &lt;b&gt;Bikes Your payment has arrived. This is still open: THB 1,050.00 Pay");
  });
  it("payments off: not there, whatever the browser holds", async () => {
    s.engine = null;
    for (const cookie of [undefined, SECRET]) {
      s.cookie = cookie;
      await expect(shown(BackPage())).rejects.toThrow("404");
    }
  });
  it("in another browser: one sentence, and nothing is read", async () => {
    for (const cookie of [undefined, "x"]) {
      s.cookie = cookie;
      expect(text(await shown(BackPage()))).toBe(en.PayLink.back);
    }
    expect(s.calls).toEqual([]);
  });
});
