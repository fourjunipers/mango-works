/**
 * Your own email in the sidebar, on Me and on the "no shop" page. A LINE
 * sign-in can have none: no blank is shown in its place.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../messages/en.json";

const state = vi.hoisted(() => ({
  email: undefined as string | undefined,
  name: null as string | null,
  reads: 0,
  read: "ok" as "ok" | "refused" | "throws" | "hangs",
  /** What React's cache() holds for one request. */
  request: new Map<unknown, Map<string, unknown>>(),
}));

// React's cache() remembers only inside a server request, which a test has none of.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  cache:
    <A extends unknown[], T>(fn: (...args: A) => T) =>
    (...args: A): T => {
      const calls = state.request.get(fn) ?? new Map<string, unknown>();
      state.request.set(fn, calls);
      const key = JSON.stringify(args);
      if (!calls.has(key)) calls.set(key, fn(...args));
      return calls.get(key) as T;
    },
}));

vi.mock("server-only", () => ({}));
vi.mock("next-intl/server", () => ({
  getLocale: async () => "en",
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale: "en",
      messages: en,
      namespace: namespace as never,
    }),
}));
// The layout's own provider reads Next's request config, which a test has
// none of: with no locale it passes its children on.
vi.mock("next-intl", async (original) => {
  const real = await original<typeof import("next-intl")>();
  return {
    ...real,
    NextIntlClientProvider: (
      props: React.ComponentProps<typeof real.NextIntlClientProvider>,
    ) =>
      props.locale ? (
        <real.NextIntlClientProvider {...props} />
      ) : (
        props.children
      ),
  };
});
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/shop/me",
  useRouter: () => ({}),
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock("@/components/sign-out-button", () => ({ SignOutButton: () => null }));
vi.mock("@/app/actions", () => ({ setPreference: async () => {} }));
vi.mock("@/lib/session", () => ({
  getUser: async () => ({ id: "u-1", email: state.email }),
  getMemberships: async () => [],
  requireMembership: async () => ({
    user: { id: "u-1", email: state.email },
    memberships: [],
    membership: {
      id: "m-1",
      role: "staff",
      tenant: { id: "t-1", slug: "shop", name: "Shop" },
    },
  }),
}));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    from: () => ({
      select: () => ({
        limit: async () => ({ data: [], error: null }),
        then: (go: (v: unknown) => unknown) => go({ data: [], error: null }),
      }),
    }),
    rpc: async () => {
      state.reads++;
      if (state.read === "hangs") return new Promise(() => {});
      if (state.read === "throws") throw new Error("connection lost");
      if (state.read === "refused")
        return { data: null, error: { code: "57014", message: "secret" } };
      return {
        data: [{ user_id: "u-1", name: state.name, email: null }],
        error: null,
      };
    },
  }),
}));

const { default: StartPage } = await import("@/app/(start)/page");
const { default: MePage } = await import("@/app/[tenant]/me/page");
const { default: TenantLayout } = await import("@/app/[tenant]/layout");

const text = (node: ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  )
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");

const props = { params: Promise.resolve({ tenant: "shop" }) };
const me = async () =>
  text(await MePage({ ...props, searchParams: Promise.resolve({}) }));
const shell = async () =>
  text(await TenantLayout({ ...props, children: null }));

beforeEach(() => {
  state.email = undefined;
  state.name = null;
  state.reads = 0;
  state.read = "ok";
  state.request.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("your own email", () => {
  it("is shown as before when there is one, with no extra read", async () => {
    state.email = "ploy@shop.test";
    expect(await me()).toContain("Signed in as ploy@shop.test");
    expect(await shell()).toContain("ploy@shop.test");
    expect(state.reads).toBe(0);
    expect(text(await StartPage())).toContain(
      "You're signed in as ploy@shop.test, but you're not in a shop's team yet.",
    );
  });

  it("none: your name, as the Team page has it", async () => {
    state.name = "Somchai";
    expect(await me()).toContain("Signed in as Somchai");
    expect(await shell()).toContain("Somchai");
  });

  it("neither: No name yet", async () => {
    expect(await me()).toContain("Signed in as No name yet");
    expect(await shell()).toContain("No name yet");
  });

  it("the names are read once for the whole page", async () => {
    state.name = "Somchai";
    await Promise.all([shell(), me()]);
    expect(state.reads).toBe(1);
  });

  it.each(["refused", "throws"] as const)(
    "a read that fails (%s): No name yet, and the page still shows",
    async (read) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      state.name = "Somchai";
      state.read = read;
      expect(await shell()).toContain("No name yet");
      expect(await me()).toContain("Signed in as No name yet");
      expect(log).toHaveBeenCalledOnce();
      expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
    },
  );

  it("a read that never answers: the page goes on after a second", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers();
    state.read = "hangs";
    const page = Promise.all([shell(), me()]);
    await vi.advanceTimersByTimeAsync(1000);
    const [sidebar, own] = await page;
    expect(sidebar).toContain("No name yet");
    expect(own).toContain("Signed in as No name yet");
  });

  it("no shop and no email: a sentence with no gap in it", async () => {
    expect(text(await StartPage())).toContain(
      "You're signed in, but you're not in a shop's team yet.",
    );
  });
});
