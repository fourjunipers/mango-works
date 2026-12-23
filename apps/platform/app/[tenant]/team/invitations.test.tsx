/**
 * The invitation part of the Team page as the server draws it (no DOM here:
 * react-dom/server). What pressing does is in e2e-built/team-invites.spec.ts.
 */
import { Children, isValidElement, type ComponentProps, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import th from "../../../messages/th.json";

const state = vi.hoisted(() => ({
  locale: "en" as "en" | "th",
  role: "owner",
  site: "https://platform.example.test" as string | null,
  links: null as unknown,
}));
const messages = () => (state.locale === "en" ? en : th);

vi.mock("@/lib/access", () => ({
  requireArea: async () => ({
    user: { id: "u-1", email: undefined },
    membership: { id: "m-0", role: state.role, tenant: { id: "t-1", name: "Shop" } },
  }),
}));
vi.mock("@/lib/qr", () => ({ siteOrigin: async () => state.site }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<object>()),
  useRouter: () => ({}),
}));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    rpc: async (name: string) =>
      name === "tenant_members"
        ? { data: [], error: null }
        : { data: state.links, error: state.links ? null : { code: "57014", message: "" } },
  }),
}));
vi.mock("./actions", () => ({}));
vi.mock("./invitation-actions", () => ({}));
vi.mock("next-intl/server", () => ({
  getLocale: async () => state.locale,
  getTranslations: async (namespace: string) =>
    createTranslator({ locale: state.locale, messages: messages(), namespace: namespace as never }),
}));

const { default: TeamPage } = await import("./page");
const { Reminder, ReminderLine } = await import("./reminder");

const page = () =>
  TeamPage({ params: Promise.resolve({ tenant: "shop" }), searchParams: Promise.resolve({}) });
const draw = (node: ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={state.locale} messages={messages()} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );
const uuid = (n: number) => `a0000000-0000-4000-8000-00000000000${n}`;
const open = (n: number, role: string, can_withdraw: boolean, note: string | null = null) => ({
  id: uuid(n), role, note, last_day: "2026-12-28", can_withdraw,
});
const roleValues = (html: string) =>
  [...html.split('id="invite-role"')[1].split("</select>")[0].matchAll(/value="(\w+)"/g)].map((m) => m[1]);
const count = (html: string, words: string) => html.split(words).length - 1;

beforeEach(() => {
  Object.assign(state, {
    locale: "en",
    role: "owner",
    site: "https://platform.example.test",
    links: { ok: true, open: [], used: [] },
  });
});

describe("the form", () => {
  it("an owner may choose manager, staff, mechanic or driver; a manager the last three; never owner", async () => {
    expect(roleValues(draw(await page()))).toEqual(["manager", "staff", "mechanic", "driver"]);
    state.role = "manager";
    expect(roleValues(draw(await page()))).toEqual(["staff", "mechanic", "driver"]);
  });

  it("no site address: no form and no new link, and the open ones can still be withdrawn", async () => {
    state.site = null;
    state.links = { ok: true, open: [open(1, "staff", true)], used: [] };
    const html = draw(await page());
    expect(html).not.toContain("invite-role");
    expect(html).toContain(en.Team.invite.noAddress.replaceAll("'", "&#x27;"));
    expect(html).not.toContain(">Make a new link<");
    expect(count(html, ">Withdraw<")).toBe(1);
  });
});

describe("Waiting to join", () => {
  it("note, role and last day; buttons only on what this person may withdraw", async () => {
    state.role = "manager";
    state.links = {
      ok: true,
      open: [open(1, "mechanic", true, "Somchai, new mechanic"), open(2, "manager", false)],
      used: [
        { id: uuid(3), note: "Nok", used_by: "Som" },
        { id: uuid(4), note: null, used_by: "Dao" },
        { id: uuid(5), note: null, used_by: null },
      ],
    };
    const html = draw(await page());
    expect(html).toContain("Somchai, new mechanic");
    expect(html).toContain("Mechanic · until Monday 28 December");
    expect(count(html, ">Withdraw<")).toBe(1);
    expect(count(html, ">Make a new link<")).toBe(1);
    expect(html).toContain("Joined with a link: Som, Nok<");
    expect(html).toContain("Joined with a link: Dao<");
    expect(html).toContain("Joined with a link: No name yet<");
    state.locale = "th";
    const thai = draw(await page());
    expect(thai).toContain("ช่าง · ถึงวันจันทร์ที่ 28 ธันวาคม");
    expect(thai).toContain("เข้าร่วมด้วยลิงก์: Som, Nok");
  });

  it("links that couldn't be read: says so, not that there are none; the team still shows", async () => {
    state.links = null;
    const html = draw(await page());
    expect(html).toContain("couldn&#x27;t be read");
    expect(html).not.toContain(en.Team.invite.noneOpen);
  });
});

describe("the reminder", () => {
  function linksOf(node: ReactNode): string[] | null | undefined {
    for (const child of Children.toArray(node)) {
      if (!isValidElement<{ children?: ReactNode }>(child)) continue;
      if (child.type === Reminder)
        return (child.props as unknown as ComponentProps<typeof Reminder>).links;
      const inside = linksOf(child.props.children);
      if (inside !== undefined) return inside;
    }
  }

  it("counts only the links this person may withdraw: none for a manager when only a manager's is open", async () => {
    state.links = { ok: true, open: [open(1, "manager", false)], used: [] };
    expect(linksOf(await page())).toEqual([]);
    state.links = { ok: true, open: [open(1, "manager", false), open(2, "staff", true)], used: [] };
    expect(linksOf(await page())).toEqual([uuid(2)]);
  });

  it("links that couldn't be read are not the same as none", async () => {
    state.links = null;
    expect(linksOf(await page())).toBeNull();
  });

  const line = (name: string, unnamed: boolean, links: number | null) =>
    draw(<ReminderLine person={{ name, unnamed }} count={links} />);

  it("one link, more than one, a person with no name", () => {
    expect(line("Som", false, 1)).toContain("1 invitation link is still open. Withdraw it if Som may have it.");
    expect(line("Som", false, 3)).toContain("3 invitation links are still open. Withdraw any that Som may have.");
    expect(line("No name yet", true, 1)).toContain("Withdraw it if this person may have it.");
    expect(line("Som", false, 1)).toContain('href="#open-links"');
    state.locale = "th";
    expect(line("ส้ม", false, 1)).toContain("ยังมีลิงก์คำเชิญที่เปิดอยู่ 1 ลิงก์ โปรดยกเลิกหาก ส้ม อาจมีลิงก์นี้");
    expect(line("x", true, 2)).toContain("ยังมีลิงก์คำเชิญที่เปิดอยู่ 2 ลิงก์ โปรดยกเลิกลิงก์ที่ บุคคลนี้ อาจมีอยู่");
  });

  it("links that couldn't be read: says so, and names the person, as a refresh forgets them", () => {
    expect(line("Som", false, null)).toContain(
      "Invitation links may still be open, but they couldn&#x27;t be read. Refresh the page and look at the open links. Withdraw any that Som may have.",
    );
    expect(line("No name yet", true, null)).toContain("Withdraw any that this person may have.");
    expect(line("Som", false, null)).not.toContain("<a ");
    state.locale = "th";
    expect(line("ส้ม", false, null)).toContain("อ่านรายการไม่ได้");
    expect(line("ส้ม", false, null)).toContain("ส้ม");
    expect(draw(<ReminderLine person={null} count={null} />)).toBe("");
  });

  it("nobody removed, or no link open: nothing", () => {
    expect(draw(<ReminderLine person={null} count={2} />)).toBe("");
    expect(line("Som", false, 0)).toBe("");
  });
});
