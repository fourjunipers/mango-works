/**
 * Stage 12's help articles (docs/phase-3-plan.md §8 row 12: "help articles
 * (Fable checks payments and refunds)"), for what stages 11 and 12 built and
 * for taking payments and refunds on the order page. Each article is in
 * English and Thai on the same path (docs/help/README.md), has the front
 * matter the README asks for, is in the README's index, and quotes the
 * screen's words exactly: every bold quotation (**"…"**) is a message of
 * en.json (English) or th.json (Thai), whole or in part.
 *
 * The payments and refunds articles got their own Fable check before merge
 * (MERGE on PR 125); they are kept in their own files, listed here. An
 * article still waiting for that check is marked in the README's index.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import th from "@/messages/th.json";

const help = new URL("../../../docs/help/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, help), "utf8");

/** The articles, by their path under en/ and th/. */
export const STAGE_12_ARTICLES = [
  "calendar/vehicle-timeline.md",
  "calendar/month-calendar.md",
  "coupons/uses-per-customer.md",
  "pricing-settings/returning-customer-discount.md",
  "products/retire-a-service.md",
  "orders/take-a-payment.md",
  "orders/refund-or-write-off-credit.md",
];

/**
 * Issue 127: the order screens of Phase 3 stages 9 and 10 (New order, the
 * order page's actions, the Today board, the order list, Settings › Orders),
 * in English and Thai. The Thai texts wait for Korn's review
 * (docs/platform/thai-review-products.md, "Issue 127").
 */
export const ORDER_SCREEN_ARTICLES = [
  "orders/create-an-order.md",
  "orders/pick-up-a-rental.md",
  "orders/return-a-rental.md",
  "orders/add-an-extra-charge.md",
  "orders/return-early.md",
  "orders/edit-return-time.md",
  "orders/extend-a-rental.md",
  "orders/swap-a-vehicle.md",
  "orders/change-rental-dates.md",
  "orders/cancel-a-rental-or-order.md",
  "orders/security-deposit.md",
  "orders/undo-archive-and-restore.md",
  "orders/find-an-order.md",
  "dashboard/today-board.md",
  "shop-settings/order-settings.md",
];

/**
 * The Customers screens (customer profiles 2), in English and Thai. The Thai
 * texts wait for review (docs/platform/thai-review-products.md).
 */
export const CUSTOMER_ARTICLES = [
  "customers/find-a-customer.md",
  "customers/add-or-edit-a-customer.md",
  "customers/do-not-rent.md",
  "customers/archive-a-customer.md",
  "customers/merge-two-customers.md",
  "customers/delete-a-customer.md",
  "customers/passport-and-documents.md",
  "shop-settings/file-storage.md",
];

/**
 * The Cash screens (cash close 3), in English and Thai. The Thai texts wait
 * for review (docs/platform/thai-review-products.md).
 */
export const CASH_ARTICLES = [
  "cash/what-the-drawer-figure-means.md",
  "cash/record-cash-paid-out.md",
  "cash/collect-cash.md",
  "cash/close-the-day.md",
  "cash/reopen-todays-close.md",
  "cash/past-closes.md",
];

/**
 * The fleet care screens (fleet care 6 and 7), in English and Thai. The Thai texts
 * wait for review.
 */
export const FLEET_CARE_ARTICLES = [
  "shop-settings/set-up-fleet-care.md",
  "products/set-a-service-schedule.md",
  "fleet/see-what-service-is-due.md",
  "fleet/record-tax-and-insurance.md",
  "fleet/update-odometer.md",
  "maintenance/see-services-due.md",
  "maintenance/use-the-bike-card.md",
  "maintenance/log-a-job.md",
  "maintenance/change-close-or-void-a-job.md",
];

/**
 * Team invitations: "Invite someone", and the articles it changed, in English
 * and Thai (docs/platform/thai-review-products.md, "Team invitations").
 */
export const TEAM_ARTICLES = [
  "team/invite-someone.md",
  "team/remove-someone.md",
  "team/change-a-role.md",
  "team/what-each-role-can-do.md",
  "account/sign-in.md",
];

/**
 * The reports (sales plan, merge 2), in English and Thai. The Thai texts wait
 * for review (docs/platform/thai-review-products.md). What is theirs alone is
 * in report-help.test.ts.
 */
export const REPORT_ARTICLES = [
  "reports/read-the-sales-page.md",
  "reports/compare-with-the-cash-close.md",
  "reports/download-sales-as-csv.md",
  "reports/money-owed.md",
  "reports/cash-paid-out.md",
];

/** A shop's papers (documents-and-emails.md part 2.1), drafts for Korn. */
export const PAPER_ARTICLES = [
  "orders/papers.md",
  "orders/see-all-papers.md",
  "shop-settings/papers.md",
];

/** Every article this file checks. */
const ALL_ARTICLES = [
  ...PAPER_ARTICLES,
  ...STAGE_12_ARTICLES,
  ...ORDER_SCREEN_ARTICLES,
  ...CUSTOMER_ARTICLES,
  ...CASH_ARTICLES,
  ...FLEET_CARE_ARTICLES,
  ...TEAM_ARTICLES,
  ...REPORT_ARTICLES,
];

/** Kept apart for Fable's check (plan §8 row 12); Fable checked them on PR 125 (MERGE). */
export const FABLE_CHECKED = [
  "orders/take-a-payment.md",
  "orders/refund-or-write-off-credit.md",
];

/** Articles still waiting for Fable's check: each marked so in the README's index, and no other. */
export const FABLE_WAITING: string[] = [];

const MARKER = "(waiting for Fable's check)";

function strings(tree: unknown): string[] {
  if (typeof tree === "string") return [tree];
  if (tree && typeof tree === "object")
    return Object.values(tree).flatMap(strings);
  return [];
}

/** Typographic quotes in the files and straight ones in an article read the same. */
const plain = (s: string) => s.replace(/[’‘]/g, "'").replace(/[“”]/g, '"');
const messages = { en: strings(en).map(plain), th: strings(th).map(plain) };

function frontMatter(text: string) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n/);
  expect(m, "front matter").not.toBeNull();
  const fields: Record<string, string> = {};
  for (const line of m![1].split("\n")) {
    const at = line.indexOf(":");
    if (at > 0) fields[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return { fields, body: text.slice(m![0].length) };
}

/** Bold quotations: **"…"**, the message itself without the quotes. */
const quotes = (body: string) =>
  [...body.matchAll(/\*\*"([^"*]+)"\*\*/g)].map((m) => plain(m[1]));

describe("Stage 12 accept: help articles for stages 11 and 12, in English and Thai", () => {
  it.each(ALL_ARTICLES)(
    "%s is there in English and Thai, with its front matter",
    (path) => {
      for (const lang of ["en", "th"] as const) {
        expect(
          existsSync(new URL(`${lang}/${path}`, help)),
          `${lang}/${path}`,
        ).toBe(true);
        const { fields, body } = frontMatter(read(`${lang}/${path}`));
        for (const key of [
          "title",
          "summary",
          "keywords",
          "screens",
          "updated",
        ])
          expect(fields[key], `${lang}/${path}: ${key}`).toBeTruthy();
        expect(body, `${lang}/${path}: heading`).toContain(`# ${fields.title}`);
        // Keywords in English and Thai script, for search in either language.
        expect(fields.keywords).toMatch(/[a-z]/);
        expect(fields.keywords).toMatch(/[฀-๿]/);
      }
      // One set of screens and roles, so the two can't drift apart.
      const enFields = frontMatter(read(`en/${path}`)).fields;
      const thFields = frontMatter(read(`th/${path}`)).fields;
      expect(thFields.screens).toBe(enFields.screens);
      expect(thFields.roles).toBe(enFields.roles);
      // The Thai article is found by every English search word too (Fable, PR 125).
      const words = (list: string) =>
        list
          .replace(/^\[|\]$/g, "")
          .split(",")
          .map((w) => w.trim());
      for (const word of words(enFields.keywords))
        expect(
          words(thFields.keywords),
          `th/${path} keyword "${word}"`,
        ).toContain(word);
    },
  );

  it.each(ALL_ARTICLES)(
    "%s quotes the screen's own words, in each language",
    (path) => {
      for (const lang of ["en", "th"] as const) {
        const found = quotes(frontMatter(read(`${lang}/${path}`)).body);
        expect(
          found.length,
          `${lang}/${path} quotes at least one message`,
        ).toBeGreaterThan(0);
        for (const q of found)
          expect(
            messages[lang].some((m) => m.includes(q)),
            `${lang}/${path}: "${q}" is not in ${lang}.json`,
          ).toBe(true);
      }
    },
  );

  it("every article is in the README's index, in English and Thai", () => {
    const readme = read("README.md");
    for (const path of ALL_ARTICLES) {
      expect(readme, `en/${path}`).toContain(`(en/${path})`);
      expect(readme, `th/${path}`).toContain(`(th/${path})`);
    }
  });

  it("no article says that inviting people comes later", () => {
    for (const lang of ["en", "th"] as const)
      for (const path of TEAM_ARTICLES) {
        const text = read(`${lang}/${path}`);
        expect(text, `${lang}/${path}`).not.toMatch(
          /invit[^.]*later update|later update[^.]*invit|ask Mango Works|asks Mango Works/i,
        );
        if (path !== "team/invite-someone.md")
          expect(text, `${lang}/${path}`).toContain("invite-someone.md");
      }
  });

  it("the payments and refunds articles are files of their own, checked by Fable", () => {
    for (const path of FABLE_CHECKED) expect(STAGE_12_ARTICLES).toContain(path);
    for (const path of FABLE_CHECKED) expect(FABLE_WAITING).not.toContain(path);
  });

  it("the README marks exactly the articles still waiting for Fable's check, in English", () => {
    const lines = read("README.md").split("\n");
    const marked = lines
      .filter((l) => l.includes(MARKER))
      .map((l) => l.match(/\((?:en|th)\/([^)]+)\)/)?.[1] ?? l);
    expect(marked.sort()).toEqual([...FABLE_WAITING].sort());
    for (const path of FABLE_WAITING)
      expect(
        lines.find((l) => l.includes(`(en/${path})`)),
        `en/${path}`,
      ).toContain(MARKER);
  });
});
