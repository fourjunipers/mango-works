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
