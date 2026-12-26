/**
 * Every help article against the app itself, in both languages. What
 * help-articles.test.ts checks of the articles on its lists, this file
 * checks of all of them: the words in bold are words of the screens, the
 * links lead somewhere, and the pages about roles and menus say what
 * lib/roles.ts and its neighbours say.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canCash } from "@/lib/cash-permissions";
import {
  canSeeCustomers,
  deletesCustomers,
  managesCustomers,
} from "@/lib/customers";
import { canPapers } from "@/lib/papers-permissions";
import { canReport } from "@/lib/report-permissions";
import { canSeeArea, canSeeTab, roles, tabsFor, type Role } from "@/lib/roles";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import { NOT_ON_A_SCREEN } from "./help-own-words";

const help = new URL("../../../docs/help/", import.meta.url);
const langs = ["en", "th"] as const;
type Lang = (typeof langs)[number];
const read = (path: string) => readFileSync(new URL(path, help), "utf8");
const articles = (lang: Lang): string[] =>
  readdirSync(new URL(`${lang}/`, help), { withFileTypes: true })
    .filter((area) => area.isDirectory())
    .flatMap((area) =>
      readdirSync(new URL(`${lang}/${area.name}/`, help)).map(
        (file) => `${area.name}/${file}`,
      ),
    )
    .sort();
const all = langs.flatMap((lang) =>
  articles(lang).map((path) => `${lang}/${path}`),
);
const body = (text: string) => text.split("\n---\n").slice(1).join("\n---\n");

function strings(tree: unknown): string[] {
  if (typeof tree === "string") return [tree];
  if (tree && typeof tree === "object")
    return Object.values(tree).flatMap(strings);
  return [];
}
const plain = (s: string) =>
  s
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s*\n\s*/g, " ");
const messages = { en: strings(en).map(plain), th: strings(th).map(plain) };

/** The bold words of an article, a quoted message without its quotes. */
const bold = (text: string) =>
  [...body(text).matchAll(/\*\*([^*]+)\*\*/g)].map((m) =>
    plain(m[1]).replace(/^"|"$/g, ""),
  );

/** On a screen: a message, or a part of one; "Settings › Papers" by its parts. */
const onScreen = (lang: Lang, words: string) =>
  messages[lang].some((m) => m.includes(words)) ||
  (words.includes(" › ") &&
    words.split(" › ").every((part) => messages[lang].some((m) => m === part)));

describe("every help article", () => {
  it.each(all)("%s has no bold word that no screen shows", (path) => {
    const lang = path.slice(0, 2) as Lang;
    const own = NOT_ON_A_SCREEN[path] ?? [];
    const unknown = bold(read(path)).filter(
      (w) => !onScreen(lang, w) && !own.includes(w),
    );
    expect([...new Set(unknown)]).toEqual([]);
  });

  it("the list of an article's own bold words holds nothing that is gone", () => {
    for (const [path, words] of Object.entries(NOT_ON_A_SCREEN)) {
      const lang = path.slice(0, 2) as Lang;
      const there = bold(read(path));
      for (const w of words) {
        expect(there, `${path}: ${w}`).toContain(w);
        expect(
          onScreen(lang, w),
          `${path}: "${w}" is on a screen after all`,
        ).toBe(false);
      }
    }
  });

  it("links to articles that are there, and is in the README's index", () => {
    const readme = read("README.md");
    const broken = all.flatMap((path) =>
      [...read(path).matchAll(/\]\(([^)#]+)/g)]
        .map((m) => m[1])
        .filter(
          (to) =>
            !/^https?:/.test(to) &&
            !existsSync(new URL(to, new URL(path, help))),
        )
        .map((to) => `${path} -> ${to}`),
    );
    expect(broken).toEqual([]);
    expect(all.filter((path) => !readme.includes(`(${path})`))).toEqual([]);
  });

  it("every Thai article has its English one", () => {
    const english = articles("en");
    expect(articles("th").filter((path) => !english.includes(path))).toEqual(
      [],
    );
  });

  it.each(articles("en"))(
    "%s doesn't say that orders are still to come",
    (path) => {
      expect(read(`en/${path}`)).not.toMatch(
        /orders[^.\n]*(come|comes|coming) in a later update|comes with orders, in a later update|orders, which are not built yet|aren't recorded on the platform yet/i,
      );
    },
  );
});

describe("what main has and staff must be able to look up", () => {
  it.each([
    "customers/passport-and-documents.md",
    "shop-settings/file-storage.md",
  ])("%s is there in both languages", (path) => {
    for (const lang of langs)
      expect(existsSync(new URL(`${lang}/${path}`, help)), lang).toBe(true);
  });

  it("changing a role says that an older sign-in is refused", () => {
    expect(read("en/team/change-a-role.md")).toContain(
      en.Team.errorRecentSignIn,
    );
    expect(read("th/team/change-a-role.md")).toContain(
      th.Team.errorRecentSignIn,
    );
  });
});

describe("what an article says of its own screen", () => {
  /** [article, what it says, what it must not say] */
  const says: [string, string[], string[]][] = [
    ["en/orders/take-a-payment.md", ["If you left or reloaded the page, look at the payments before you record it again."], []],
    ["th/orders/take-a-payment.md", ["ถ้าออกจากหน้าหรือโหลดหน้าใหม่แล้ว ให้ดูรายการชำระเงินก่อนบันทึกอีกครั้ง"], []],
    ["en/orders/security-deposit.md", ["If you left or reloaded the page, look at the deposit box before you record it again."], []],
    ["th/orders/security-deposit.md", ["ถ้าออกจากหน้าหรือโหลดหน้าใหม่แล้ว ให้ดูกล่องเงินมัดจำก่อนบันทึกอีกครั้ง"], []],
    ["en/shop-settings/shop-details.md", ["saving the order settings (Settings › Orders)"], []],
    ["en/customers/merge-two-customers.md", ["the kept customer now has the number you chose"], ["Someone changed it after you opened the page"]],
    ["th/customers/merge-two-customers.md", ["ลูกค้าที่เก็บไว้มีเลขที่คุณเลือกแล้ว"], ["มีคนเปลี่ยนเลขหลังจากคุณเปิดหน้านี้"]],
    ["en/shop-settings/file-storage.md", [en.Files.problem.just_sent, "waits under **Still to delete**", "the connection is checked once a day", "isn't switched on yet"], ["add, open or delete photos until", "for your shop yet"]],
    ["th/shop-settings/file-storage.md", [th.Files.problem.just_sent, "จะรออยู่ใน **ยังต้องลบ**", "ตรวจการเชื่อมต่อวันละครั้ง", "ยังไม่เปิดใช้งาน"], ["เพิ่ม เปิด หรือลบรูปได้จนกว่า", "ยังไม่เปิดให้ร้านของคุณ"]],
    ["en/customers/passport-and-documents.md", ["under a customer you have just added", "The customer may have been deleted or merged.", `**${en.Files.photos.remove}** takes off`, "isn't switched on yet"], [en.Files.problem.just_sent, "Remove {type}", "They were deleted or merged", "for your shop yet"]],
    ["th/customers/passport-and-documents.md", ["จะแสดงใต้ลูกค้าที่เพิ่งเพิ่ม", "ลูกค้าอาจถูกลบหรือถูกรวมแล้ว", `**${th.Files.photos.remove}** เพื่อเอารูป`, "ยังไม่เปิดใช้งาน"], [th.Files.problem.just_sent, "นำ{type}ออก", "ยังไม่เปิดให้ร้านของคุณ"]],
    ["th/account/sign-in.md", [th.Login.errorSignout], []],
    ["en/orders/create-an-order.md", [`**${en.OrderPage.totals.deposit}** (not in the total or in what is due)`], []],
    ["th/orders/create-an-order.md", [`**${th.OrderPage.totals.deposit}** (ไม่รวมในยอดรวมหรือยอดที่ต้องชำระ)`], []],
    ["en/team/what-each-role-can-do.md", ["| Take payments; take, give back or keep deposits | Yes | Yes | Yes | No | No |", "| Undo a pickup or a return, refund money, keep money paid too much | Yes | Yes | If switched on | No | No |", "| Record road tax, insurance or an inspection (cost: when the shop tracks costs) |", "| Correct a tax or insurance record (cost: when the shop tracks costs) |"], ["Undo a step"]],
    ["th/team/what-each-role-can-do.md", ["| รับชำระเงิน และรับ คืน หรือหักเงินมัดจำ | ได้ | ได้ | ได้ | ไม่ได้ | ไม่ได้ |", "| ย้อนการรับรถหรือการคืนรถ คืนเงิน และเก็บเงินที่ชำระเกินไว้ | ได้ | ได้ | เมื่อร้านเปิดให้ | ไม่ได้ | ไม่ได้ |", "| บันทึกภาษีรถ ประกัน หรือการตรวจสภาพ (ค่าใช้จ่าย: เมื่อร้านเก็บค่าใช้จ่าย) |", "| แก้ไขบันทึกภาษีหรือประกัน (ค่าใช้จ่าย: เมื่อร้านเก็บค่าใช้จ่าย) |"], ["ย้อนขั้นตอน"]],
  ];
  it.each(says)("%s", (path, there, gone) => {
    const text = read(path);
    for (const words of there) expect(text).toContain(words);
    for (const words of gone) expect(text).not.toContain(words);
  });
});

describe("who sees what, as lib/roles.ts has it", () => {
  /** The row whose first cell begins with these bold words: its five answers. */
  function row(lang: Lang, words: string): string[] {
    const line = read(`${lang}/team/what-each-role-can-do.md`)
      .split("\n")
      .find((l) => l.startsWith(`| **${words}**`));
    expect(line, `${lang}: a row for ${words}`).toBeDefined();
    return line!
      .split("|")
      .slice(2, 7)
      .map((cell) => cell.trim());
  }
  const no = { en: "No", th: "ไม่ได้" };
  const sees = (lang: Lang, words: string) =>
    row(lang, words).map((cell) => cell !== no[lang]);
  const by = (may: (role: Role) => boolean) => roles.map(may);

  it.each(langs)("the table of tabs and pages (%s)", (lang) => {
    const m = lang === "en" ? en : th;
    expect(sees(lang, m.Nav.dashboard)).toEqual(
      by((r) => canSeeTab(r, "dashboard")),
    );
    expect(sees(lang, m.Nav.orders)).toEqual(by((r) => canSeeTab(r, "orders")));
    expect(sees(lang, m.Nav["new-order"])).toEqual(
      by((r) => canSeeTab(r, "new-order")),
    );
    expect(sees(lang, m.Nav.maintenance)).toEqual(
      by((r) => canSeeTab(r, "maintenance")),
    );
    expect(sees(lang, m.Nav["price-check"])).toEqual(
      by((r) => canSeeTab(r, "price-check")),
    );
    expect(sees(lang, m.Nav.calendar)).toEqual(
      by((r) => canSeeTab(r, "calendar")),
    );
    expect(sees(lang, m.Nav.customers)).toEqual(by(canSeeCustomers));
    expect(sees(lang, m.Nav.cash)).toEqual(by((r) => canCash(r, "read")));
    expect(sees(lang, m.Reports.menu)).toEqual(by(canReport));
    expect(sees(lang, m.Papers.title)).toEqual(by((r) => canPapers(r, "list")));
    expect(sees(lang, m.Nav.locations)).toEqual(
      by((r) => canSeeArea(r, "locations")),
    );
    expect(sees(lang, m.Nav.team)).toEqual(by((r) => canSeeArea(r, "team")));
  });

  it("the customer rows", () => {
    const text = read("en/team/what-each-role-can-do.md");
    const answers = (start: string) =>
      text
        .split("\n")
        .find((l) => l.startsWith(start))!
        .split("|")
        .slice(2, 7)
        .map((cell) => cell.trim() !== "No");
    expect(answers("| [Merge two customers]")).toEqual(by(managesCustomers));
    expect(answers("| [Delete a customer]")).toEqual(by(deletesCustomers));
  });

  it("the article about the menus names every tab of a role", () => {
    const text = read("en/account/switch-shop-and-device.md");
    const line = (start: string) =>
      text.split("\n").find((l) => l.startsWith(start)) ?? "";
    const names = (role: Role) =>
      tabsFor(role).map((tab) => `**${en.Nav[tab]}**`);
    for (const name of names("staff"))
      expect(line("- Owners, managers and staff:")).toContain(name);
    for (const name of names("mechanic"))
      expect(line("- Mechanics:")).toContain(name);
    for (const name of names("driver"))
      expect(line("- Drivers:")).toContain(name);
    expect(line("- Owners, managers and staff:")).not.toContain(
      `**${en.Nav["price-check"]}**`,
    );
  });
});
