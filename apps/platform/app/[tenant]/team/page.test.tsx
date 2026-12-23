/**
 * The Team page with members who have no name and no email (a LINE sign-in
 * can give neither), rendered to HTML (no DOM test setup in apps/platform:
 * react-dom/server).
 */
import { Children, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import th from "../../../messages/th.json";

type Row = {
  membership_id: string;
  user_id: string;
  role: string;
  name: string | null;
  email: string | null;
  created_at: string;
};

const state = vi.hoisted(() => ({
  locale: "en" as "en" | "th",
  rows: [] as unknown[],
  error: null as { code: string; message: string } | null,
}));

vi.mock("@/lib/access", () => ({
  requireArea: async () => ({
    user: { id: "u-owner", email: undefined },
    membership: {
      id: "m-0",
      role: "owner",
      tenant: { id: "t-1", name: "Shop" },
    },
  }),
}));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    rpc: async () => ({
      data: state.error ? null : state.rows,
      error: state.error,
    }),
  }),
}));
vi.mock("./actions", () => ({ changeMember: async () => ({}) }));
vi.mock("./invitation-actions", () => ({}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<object>()),
  useRouter: () => ({}),
}));
vi.mock("@/lib/qr", () => ({ siteOrigin: async () => "https://platform.example.test" }));
vi.mock("next-intl/server", () => ({
  getLocale: async () => state.locale,
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale: state.locale,
      messages: state.locale === "en" ? en : th,
      namespace: namespace as never,
    }),
}));

const { default: TeamPage } = await import("./page");
const { MemberRow, removeQuestion } = await import("./member-row");

const row = (
  id: string,
  name: string | null,
  email: string | null,
  role = "staff",
): Row => ({
  membership_id: id,
  user_id: `u-${id}`,
  role,
  name,
  email,
  created_at: "2026-12-01T00:00:00Z",
});

async function render() {
  const page = await TeamPage({
    params: Promise.resolve({ tenant: "shop" }),
    searchParams: Promise.resolve({}),
  });
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale={state.locale}
      messages={state.locale === "en" ? en : th}
      timeZone="UTC"
    >
      {page}
    </NextIntlClientProvider>,
  );
}

/** The names shown, top to bottom. */
const names = (html: string) =>
  [...html.matchAll(/<p class="truncate font-medium">([^<]*)/g)].map(
    (m) => m[1],
  );

beforeEach(() => {
  state.locale = "en";
  state.error = null;
  state.rows = [
    row("m-5", null, null),
    row("m-4", "", null),
    row("m-3", "Som", null),
    row("m-2", "", "nok@shop.test"),
    row("m-1", "Anan", "anan@shop.test"),
    row("m-6", null, null, "owner"),
  ];
});

describe("the Team page", () => {
  it("members with no name and no email: shown as No name yet, last in their role", async () => {
    expect(names(await render())).toEqual([
      "No name yet",
      "Anan",
      "nok@shop.test",
      "Som",
      "No name yet",
      "No name yet",
    ]);
  });

  it("in Thai", async () => {
    state.locale = "th";
    expect(names(await render()).at(-1)).toBe("ยังไม่มีชื่อ");
  });

  it("the same page however the database orders them", async () => {
    const first = await render();
    state.rows = [...state.rows].reverse();
    expect(await render()).toBe(first);
  });

  it("a failed team read fails the page: never an empty or partial team", async () => {
    state.error = { code: "57014", message: "statement timeout" };
    await expect(render()).rejects.toBe(state.error);
  });
});

/** What the page hands each member's row, top to bottom. */
function rowsIn(node: ReactNode): React.ComponentProps<typeof MemberRow>[] {
  return Children.toArray(node).flatMap((child) => {
    if (!isValidElement<{ children?: ReactNode }>(child)) return [];
    return child.type === MemberRow
      ? [child.props as React.ComponentProps<typeof MemberRow>]
      : rowsIn(child.props.children);
  });
}

describe("what each row is told", () => {
  const page = () =>
    TeamPage({
      params: Promise.resolve({ tenant: "shop" }),
      searchParams: Promise.resolve({}),
    });

  it("unnamed: only someone with neither a name nor an email", async () => {
    const told = rowsIn(await page()).map(({ member }) => [
      member.membershipId,
      member.unnamed,
    ]);
    expect(told).toEqual([
      ["m-6", true],
      ["m-1", false],
      ["m-2", false],
      ["m-3", false],
      ["m-4", true],
      ["m-5", true],
    ]);
  });

  it("Thai names are in Thai order", async () => {
    state.rows = ["ขวัญ", "เก่ง", "กานต์"].map((name) => row(name, name, null));
    expect(names(await render())).toEqual(["กานต์", "เก่ง", "ขวัญ"]);
  });
});

describe("the remove question", () => {
  const ask = (locale: "en" | "th", name: string, unnamed: boolean) =>
    removeQuestion(
      createTranslator({
        locale,
        messages: locale === "en" ? en : th,
        namespace: "Team",
      }),
      { name, unnamed },
    );

  it("names the person, or says this person when they have no name", () => {
    expect(ask("en", "Som", false)).toBe("Remove Som from the team?");
    expect(ask("en", "No name yet", true)).toBe(
      "Remove this person from the team?",
    );
    expect(ask("th", "ยังไม่มีชื่อ", true)).toBe("นำบุคคลนี้ออกจากทีม?");
  });
});
