/** The merge page's screen and its refusals rendered to HTML, in English and Thai (react-dom/server). */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { mergeDetails, mergeReasons, type MergeDetail, type MergeSide } from "@/lib/customer-merge";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace() {}, refresh() {} }) }));
vi.mock("@/app/[tenant]/customers/actions", () => ({}));

const { MergeScreen, MergeRefusalMessage } = await import("./merge-screen");
const { ChangesCard, PossibleDuplicatesCard } = await import("./profile-cards");
const { DuplicateList } = await import("./duplicates");

function render(node: ReactNode, locale: "en" | "th" = "en") {
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : th}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      {node}
    </NextIntlClientProvider>,
  );
}
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").replace(/ \./g, ".");

const none = Object.fromEntries(mergeDetails.map((f) => [f, null])) as Record<MergeDetail, string | null>;
const side = (id: string, details: Partial<Record<MergeDetail, string>>, more: Partial<MergeSide> = {}): MergeSide => ({
  id, updatedAt: "x", details: { ...none, ...details }, shown: { ...none, ...details }, archived: false,
  doNotRent: false, reason: null, hasNotes: false, hasTags: false, orders: 0, ...more,
});
const john = side("k1", { full_name: "John Smith", phone: "+66811111111" });
const jon = side("m1", { full_name: "Jon Smith", phone: "089 111 2222" }, { orders: 1 });
const screen = (a: MergeSide, b: MergeSide, locale: "en" | "th" = "en") =>
  render(<MergeScreen slug="bsr" read={{ ok: true, sides: [a, b] }} />, locale);

describe("the page", () => {
  it("the one they came from is chosen first; the orders that move, what is lost, the tick and the button", () => {
    const html = screen(john, jon);
    expect(html.match(/<input[^>]*type="radio"[^>]*>/g)!.map((i) => i.includes("checked"))).toEqual([true, false]);
    const said = text(html);
    expect(said).toContain("Which one stays?");
    expect(said).toContain("1 order moves. No amount changes.");
    expect(said).toContain("Name: Jon Smith. Phone: 089 111 2222. These will be lost.");
    expect(html.match(/type="checkbox"/g)).toHaveLength(1);
    expect(said).toMatch(/This can't be undone\. Merge $/);
    expect(text(screen(jon, john))).toContain("Name: John Smith. Phone: +66811111111. These will be lost.");
  });

  it("nothing lost: no tick; nothing else said that is not so", () => {
    const html = screen(john, { ...john, id: "m2" });
    expect(html).not.toContain('type="checkbox"');
    const said = text(html);
    expect(said).toContain("No orders move.");
    for (const word of ["will be lost", "Filled", "joined", "archived", "Do not rent"]) expect(said).not.toContain(word);
  });

  it("filled, joined, brought back and Do not rent, each in a line", () => {
    const said = text(
      screen(john, side("m1", { full_name: "John Smith", email: "j@demo.test" }, {
        hasNotes: true, hasTags: true, archived: true, doNotRent: true, reason: "Unpaid damage",
      })),
    );
    expect(said).toContain("Filled in from the other customer: Email.");
    expect(said).toContain("The notes of both are joined.");
    expect(said).toContain("The tags of both are joined.");
    expect(said).toContain("One of them is archived. The kept customer will be active.");
    expect(said).toContain("The kept customer will be marked Do not rent: Unpaid damage");
  });

  it("what was typed is text, in Thai too", () => {
    const evil = side("m1", { full_name: "<img src=x>" }, { doNotRent: true, reason: "<img src=y>" });
    for (const locale of ["en", "th"] as const) expect(screen(john, evil, locale)).not.toContain("<img");
  });

  it("one that can't be merged shows why, with no button", () => {
    const html = render(<MergeScreen slug="bsr" read={{ ok: false, reason: "merged", mergedInto: "z9" }} />);
    expect(html).toContain('href="/bsr/customers/z9"');
    expect(html).not.toContain("<button");
  });
});

describe("refusals", () => {
  const draw = (reason: (typeof mergeReasons)[number], locale: "en" | "th" = "en") =>
    render(
      <MergeRefusalMessage slug="bsr" refusal={{ ok: false, reason, mergedInto: "z9" }} keep={john} merge={jon} onReload={() => {}} />,
      locale,
    );

  it("every reason has its words in both languages", () => {
    for (const reason of mergeReasons) {
      expect(text(draw(reason)).length, reason).toBeGreaterThan(15);
      expect(draw(reason, "th"), reason).toMatch(/[ก-๙]/);
    }
  });

  it("too long together: which, and both profiles to shorten one", () => {
    for (const [reason, word] of [["notes_too_long", "notes"], ["too_many_tags", "tags"], ["reason_too_long", "Do not rent"]] as const) {
      const html = draw(reason);
      expect(text(html)).toContain(word);
      expect(html).toContain('href="/bsr/customers/k1"');
      expect(html).toContain('href="/bsr/customers/m1"');
    }
  });

  it("two accounts is final: never try again", () => {
    expect(text(draw("two_accounts"))).toContain("These two can't be merged: each has its own Moto Mangos account.");
    expect(text(draw("two_accounts"))).not.toMatch(/try again/i);
  });

  it("Reload only when stale; no answer says it may have been merged and leads to the kept one", () => {
    for (const reason of mergeReasons) expect(draw(reason).includes("<button"), reason).toBe(reason === "stale");
    expect(text(draw("no_answer"))).toContain("may have been merged");
    expect(draw("no_answer")).toContain('href="/bsr/customers/k1"');
    expect(draw("merged")).toContain('href="/bsr/customers/z9"');
  });
});

describe("the profile", () => {
  const row = { id: "c2", full_name: "Ann Demo", phone: null, email: null, archived: false, matches: ["name" as const] };

  it("Merge on each possible duplicate, its address two ids; not in a form's hint", () => {
    const html = render(<PossibleDuplicatesCard slug="bsr" customerId="c1" answer={{ ok: true, rows: [row, { ...row, id: "c3" }] }} />);
    expect([...html.matchAll(/href="([^"]*merge[^"]*)"/g)].map((m) => m[1])).toEqual([
      "/bsr/customers/c1/merge/c2",
      "/bsr/customers/c1/merge/c3",
    ]);
    expect(render(<DuplicateList slug="bsr" rows={[row]} newTab />)).not.toContain("merge");
  });

  it("the changes card says a merge and how many orders moved", () => {
    const card = (orders: number, locale: "en" | "th" = "en") =>
      text(
        render(
          <ChangesCard timeZone="UTC" names={new Map()} lines={[{ key: "1", at: "2026-12-22T00:00:00Z", actor: null, changes: [{ kind: "merged", orders }] }]} />,
          locale,
        ),
      );
    expect(card(1)).toContain("Merged with another customer: 1 order moved");
    expect(card(2)).toContain("2 orders moved");
    expect(card(0)).toContain("no orders moved");
    expect(card(3, "th")).toContain("3");
  });
});
