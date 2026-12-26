/**
 * The payment window drawn (no DOM here): the rows of the one-order-page
 * plan, 17.3, as staff read them. What a press does is in
 * lib/take-money.test.ts and e2e-built/payment-window.spec.ts.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import { fillOf, takeSumOf, type TakePress, type TakeSum, type TakeWay } from "@/lib/take-money";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { TakeFields, TakeLost, TakeNotice } from "./take-money";

const render = (node: ReactNode, locale: "en" | "th" = "en") =>
  renderToStaticMarkup(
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
const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ")
    // As the app writes baht in English.
    .replace(/THB /g, "฿").trim();

const NOW = new Date("2026-12-25T03:00:00Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();
const sum = (more: {
  now?: number;
  later?: number;
  due?: number;
  inHand?: number;
  held?: boolean;
  credit?: number;
  paid?: number;
}) =>
  takeSumOf(
    {
      payments: {
        balance: (more.now ?? 0) + (more.later ?? 0) - (more.credit ?? 0),
        dues: [
          { at: at(-5), open: more.now ?? 0, total: more.now ?? 0, pickupAt: null },
          { at: at(43_200), open: more.later ?? 0, total: more.later ?? 0, pickupAt: null },
        ],
        credit: more.credit ?? 0,
        paid: more.paid ?? 0,
      },
      depositSum: {
        due: more.due ?? 0,
        inHand: more.inHand ?? 0,
        word: { key: more.held ? "heldOnCard" : "paid" },
      },
      rentals: [],
    },
    NOW,
  );

/** The form as it opens, or with what is typed over it. */
function form(
  s: TakeSum,
  {
    byHand = true,
    way = null,
    rental,
    deposit,
    pending = false,
    locale = "en",
  }: {
    byHand?: boolean;
    way?: TakeWay | null;
    rental?: string;
    deposit?: string;
    pending?: boolean;
    locale?: "en" | "th";
  } = {},
) {
  const fill = fillOf(s, byHand && s.rentalNow === 0 ? s.rentalLater : 0);
  const major = (n: number) => (n ? String(n / 100) : "");
  const html = render(
    <TakeFields
      sum={s}
      fill={fill}
      typed={{
        rental: rental ?? major(fill.rental),
        deposit: deposit ?? major(fill.deposit),
        way,
        note: "",
      }}
      onType={() => {}}
      onSend={() => {}}
      nothingReserved={false}
      refusal={null}
      currency="THB"
      timeZone="Asia/Bangkok"
      pending={pending}
    />,
    locale,
  );
  const button = /<button[^>]*type="submit"[^>]*>(.*?)<\/button>/.exec(html)!;
  const card = /<input[^>]*value="terminal"[^>]*>/.exec(html)![0];
  return {
    html,
    text: text(html),
    button: text(button[0]),
    grey: / disabled=""/.test(button[0]),
    cardGrey: / disabled=""/.test(card),
    chosen: (html.match(/checked=""/g) ?? []).length,
    fields: [...html.matchAll(/<input[^>]*id="take-(rental|deposit)"[^>]*value="([^"]*)"/g)].map(
      (m) => `${m[1]} ${m[2]}`,
    ),
  };
}

describe("the window as it opens", () => {
  it("row 1: both fields filled in, no way chosen, the button grey until one is", () => {
    const f = form(sum({ now: 75_000, due: 200_000 }));
    expect(f.fields).toEqual(["rental 750", "deposit 2000"]);
    expect(f.chosen).toBe(0);
    expect(f.grey).toBe(true);
    const cash = form(sum({ now: 75_000, due: 200_000 }), { way: "cash" });
    expect(cash).toMatchObject({ button: "Take ฿2,750.00", grey: false });
  });
  it("row 2: the deposit emptied", () => {
    expect(form(sum({ now: 75_000, due: 200_000 }), { way: "cash", deposit: "" })).toMatchObject({
      button: "Take ฿750.00",
      grey: false,
    });
  });
  it("row 3: the deposit was taken before: a line, no field", () => {
    const f = form(sum({ now: 75_000, inHand: 200_000 }), { way: "cash" });
    expect(f.fields).toEqual(["rental 750"]);
    expect(f.text).toContain("Deposit ฿2,000.00 taken");
    expect(f.button).toBe("Take ฿750.00");
  });
  it("row 4: the rental was paid: a line, no field, and the button says deposit", () => {
    const f = form(sum({ paid: 75_000, due: 200_000 }), { way: "cash" });
    expect(f.fields).toEqual(["deposit 2000"]);
    expect(f.text).toContain("Rental paid");
    expect(f.button).toBe("Take ฿2,000.00 deposit");
  });
  it("row 5: Credit card is grey while the deposit holds an amount, with its sentence; emptied, it can be chosen", () => {
    const words = "The deposit can't go on the terminal. Empty it to pay the rental by card.";
    const f = form(sum({ now: 75_000, due: 200_000 }));
    expect(f.cardGrey).toBe(true);
    expect(f.text).toContain(words);
    const empty = form(sum({ now: 75_000, due: 200_000 }), { deposit: "", way: "terminal" });
    expect(empty).toMatchObject({ cardGrey: false, chosen: 1, grey: false, button: "Take ฿750.00" });
    expect(empty.text).not.toContain(words);
  });
  it("row 5, after the card: the deposit alone, no way chosen, the button grey", () => {
    const f = form(sum({ paid: 75_000, due: 200_000 }), { byHand: false });
    expect(f).toMatchObject({ fields: ["deposit 2000"], chosen: 0, grey: true });
  });
  it("row 5a, after the deposit: the rental and what was taken", () => {
    const f = form(sum({ now: 75_000, inHand: 200_000 }), { byHand: false });
    expect(f).toMatchObject({ fields: ["rental 750"], chosen: 0, grey: true, cardGrey: false });
    expect(f.text).toContain("Deposit ฿2,000.00 taken");
  });
  it("row 5d: less typed; then what is left", () => {
    expect(form(sum({ now: 75_000, due: 200_000 }), { rental: "500", way: "cash" }).button).toBe("Take ฿2,500.00");
    expect(form(sum({ now: 25_000, inHand: 200_000, paid: 50_000 }), { byHand: false }).fields).toEqual(["rental 250"]);
  });
  it("row 5f: both emptied", () => {
    expect(form(sum({ now: 75_000, due: 200_000 }), { rental: "", deposit: "", way: "cash" })).toMatchObject({
      button: "Take",
      grey: true,
    });
  });
  it("row 6: held on a card", () => {
    expect(form(sum({ now: 75_000, inHand: 500_000, held: true })).text).toContain("Deposit ฿5,000.00 held on card");
  });
  it("row 7: a second bike added, a part of the deposit taken: what is still to pay of both", () => {
    const f = form(sum({ now: 330_000, due: 500_000, inHand: 200_000 }), { way: "cash" });
    expect(f.fields).toEqual(["rental 3300", "deposit 5000"]);
    expect(f.button).toBe("Take ฿8,300.00");
  });
  it("row 9: no word of a deposit that is never due again", () => {
    const f = form(sum({ now: 600_000 }));
    expect(f.fields).toEqual(["rental 6000"]);
    expect(f.text).not.toContain("Deposit");
  });
  it("row 9b: next week's rental: filled in by hand; after the deposit it is due later", () => {
    expect(form(sum({ later: 75_000, due: 200_000 })).fields).toEqual(["rental 750", "deposit 2000"]);
    const f = form(sum({ later: 75_000, due: 200_000 }), { byHand: false });
    expect(f.fields).toEqual(["deposit 2000"]);
    expect(f.text).toContain("Rental ฿750.00 due later");
  });
  it("row 9c: money paid too much doesn't pay the deposit", () => {
    const f = form(sum({ credit: 25_000, paid: 100_000, due: 200_000 }), { way: "cash" });
    expect(f.text).toContain("Rental paid");
    expect(f.text).toContain("฿250.00 paid too much is on this order. It does not pay the deposit.");
    expect(f.button).toBe("Take ฿2,000.00 deposit");
  });
  it("row 10: more than is open", () => {
    const f = form(sum({ now: 75_000 }), { rental: "800", way: "cash" });
    expect(f.text).toContain("At most ฿750.00");
    expect(f.grey).toBe(true);
  });
  it("a deposit above what is asked: one grey line, and it goes", () => {
    const f = form(sum({ due: 200_000 }), { deposit: "2500", way: "cash" });
    expect(f.text).toContain("฿500.00 more than asked.");
    expect(f.grey).toBe(false);
  });
  it("row 12a: everything is there: no field, the button grey", () => {
    const f = form(sum({ paid: 75_000, inHand: 200_000 }), { way: "cash" });
    expect(f).toMatchObject({ fields: [], grey: true });
  });
  it("on its way: the button is grey", () => {
    expect(form(sum({ now: 75_000 }), { way: "cash", pending: true }).grey).toBe(true);
  });
  it("in Thai", () => {
    const f = form(sum({ now: 75_000, due: 200_000 }), { way: "cash", locale: "th" });
    expect(f.text).toContain(th.OrderActions.take.noCard);
    expect(f.text).toContain("ค่าเช่า");
  });
});

describe("a lost answer (row 11)", () => {
  const press: TakePress = {
    way: "cash",
    note: "Front desk",
    rental: { amount: 75_000, key: "k1" },
    deposit: { amount: 200_000, key: "k2" },
    shown: { rentalOpen: 75_000, depositDue: 200_000 },
  };
  const lost = (p: TakePress, phase: "lost" | "sending" = "lost") =>
    text(
      render(
        <TakeLost
          press={p}
          lost={phase === "lost"}
          refusal={null}
          currency="THB"
          timeZone="Asia/Bangkok"
          pending={phase === "sending"}
          onAgain={() => {}}
        />,
      ),
    );
  it("shows both sums, and sends it again", () => {
    const t = lost(press);
    for (const words of ["Rental ฿750.00", "Deposit ฿2,000.00", "Cash", "Front desk", "Send it again"])
      expect(t).toContain(words);
    expect(t).toContain("No answer came back.");
  });
  it("shows only the part that was sent", () => {
    expect(lost({ ...press, rental: null })).not.toContain("Rental");
  });
  it("is named on the page by its sum", () => {
    const t = text(render(<TakeNotice press={press} currency="THB" timeZone="Asia/Bangkok" onOpen={() => {}} />));
    expect(t).toContain("Take payment, ฿2,750.00: no answer came back.");
  });
});
