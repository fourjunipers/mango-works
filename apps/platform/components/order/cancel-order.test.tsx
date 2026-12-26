/** Cancel order and "Paid too much" (one-order-page.md, part B), rendered to HTML. */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import {
  FIXTURE_NOW,
  canceledOrder,
  reservedOrder,
  returnedOrder,
} from "@/lib/order-view-fixtures";
import { HistoryCard } from "./history-card";
import { CancelDialog, CancelForm, type CancelFormProps } from "./cancel-dialog";
import { OrderPageView, type OrderPageHandlers } from "./order-page-view";
import { PaidTooMuch } from "./paid-too-much";

const html = (node: ReactNode, locale: "en" | "th" = "en") =>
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
const words = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const nothing = () => {};

const form = (change: Partial<CancelFormProps>, locale: "en" | "th" = "en") =>
  html(
    <CancelForm
      freesBikes
      currency="THB"
      timeZone="Asia/Bangkok"
      paid={0}
      deposit={0}
      holdOpen={false}
      mayRefund
      mayKeep
      onConfirm={nothing}
      onBack={nothing}
      {...change}
    />,
    locale,
  );
/** The choices, in order, the chosen one marked. */
const choices = (markup: string) =>
  [...markup.matchAll(/<input[^>]*type="radio"[^>]*>/g)].map(
    ([input]) => /value="(\w+)"/.exec(input)![1] + (input.includes("checked") ? "*" : ""),
  );

describe("Cancel order asks one question", () => {
  it("nothing paid: nothing to choose, nothing required, the button works at once", () => {
    for (const locale of ["en", "th"] as const) {
      const markup = form({}, locale);
      expect(choices(markup)).toEqual([]);
      expect(markup).not.toContain('type="checkbox"');
      expect(markup).not.toMatch(/<button[^>]* disabled=""/);
      for (const gone of ["Cancelled by", "Customer request", "ผู้ยกเลิก", "ลูกค้าขอยกเลิก"])
        expect(words(markup)).not.toContain(gone);
    }
    expect(words(form({}))).toContain("The bikes will be free again.");
    expect(words(form({ freesBikes: false }))).not.toContain("free again");
  });

  it("฿750 paid: Refund, Keep the money, Decide later; Refund is chosen", () => {
    const markup = form({ paid: 75000 });
    expect(choices(markup)).toEqual(["refund*", "keep", "later"]);
    const t = words(markup);
    expect(t).toContain("THB 750.00 is paid on this order:");
    expect(t).toContain("Refund THB 750.00");
    expect(t).toContain("The shop keeps THB 750.00 and owes the customer nothing. Sales don't change.".replace("'", "&#x27;"));
    expect(t).toContain("It stays on the order as “Paid too much”.");
  });

  it("the shop's two switches: only what this person may do; without Refund, Decide later is chosen", () => {
    expect(choices(form({ paid: 75000, mayKeep: false }))).toEqual(["refund*", "later"]);
    expect(choices(form({ paid: 75000, mayRefund: false }))).toEqual(["keep", "later*"]);
    const neither = form({ paid: 75000, mayRefund: false, mayKeep: false });
    expect(choices(neither)).toEqual([]);
    expect(words(neither)).toContain("Ask a manager to refund it.");
    expect(words(neither)).toContain("It stays on the order as “Paid too much”.");
  });

  it("฿750 rental and ฿2,000 deposit: the deposit is named apart, with an offer to give it back", () => {
    const markup = form({ paid: 75000, deposit: 200000 });
    const t = words(markup);
    expect(t).toContain("Refund THB 750.00");
    expect(t).toContain(
      "The deposit of THB 2,000.00 is still with the shop. It is not part of the THB 750.00.",
    );
    expect(t).toContain("Give the deposit back next");
    expect(markup).toMatch(/<input[^>]*type="checkbox"[^>]*checked=""/);
    expect(t).not.toContain("2,750");
  });

  it("only a deposit: no choice about paid money", () => {
    const markup = form({ deposit: 200000 });
    expect(choices(markup)).toEqual([]);
    expect(words(markup)).toContain("The deposit of THB 2,000.00 is still with the shop.");
    expect(words(markup)).not.toContain("not part of");
  });

  it("a card hold: the cancel does not release it, so it says that it is still open", () => {
    expect(words(form({ holdOpen: true }))).toContain(
      "The hold on the card is still open after this. It has to be released.",
    );
    expect(words(form({}))).not.toContain("hold on the card");
  });

  it("the title names the order; a draft has no number", () => {
    const dialog = (number: number | null) =>
      words(
        html(
          <CancelDialog
            open
            onClose={nothing}
            number={number}
            freesBikes
            currency="THB"
            timeZone="Asia/Bangkok"
            paid={0}
            deposit={0}
            holdOpen={false}
            mayRefund
            mayKeep
            onConfirm={nothing}
          />,
        ),
      );
    expect(dialog(1045)).toContain("Cancel order #1045?");
    expect(dialog(null)).toContain("Cancel this order?");
  });
});

describe("Paid too much", () => {
  const f = { currency: "THB", timeZone: "Asia/Bangkok" };
  it("the amount with both words beside it", () => {
    const t = words(html(<PaidTooMuch amount={75000} {...f} onRefund={nothing} onKeep={nothing} />));
    expect(t).toMatch(/Paid too much THB 750\.00 .*Refund .*Keep the money/);
    expect(t).not.toContain("Ask a manager");
  });

  it("only what this person may do; neither: a manager", () => {
    const refund = words(html(<PaidTooMuch amount={75000} {...f} onRefund={nothing} />));
    expect(refund).toContain("Refund");
    expect(refund).not.toContain("Keep the money");
    const neither = html(<PaidTooMuch amount={75000} {...f} />);
    expect(neither).not.toContain("<button");
    expect(words(neither)).toContain("Ask a manager to refund it.");
  });

  it("an archived order: nobody can refund it, a manager neither, until it is unarchived", () => {
    const page = html(
      <OrderPageView
        order={{
          ...returnedOrder,
          status: "archived",
          payments: { ...returnedOrder.payments, credit: 75000 },
        }}
        now={FIXTURE_NOW}
        handlers={{}}
      />,
    );
    expect(words(page)).toContain("The order is archived: unarchive it first.");
    expect(words(page)).not.toContain("Ask a manager");
  });

  it("nothing of it when no money is left", () => {
    expect(html(<PaidTooMuch amount={0} {...f} onRefund={nothing} onKeep={nothing} />)).toBe("");
  });
});

describe("the page", () => {
  const all: OrderPageHandlers = { onRefund: nothing, onKeep: nothing, onSettleDeposit: nothing };
  const page = (order: typeof reservedOrder, handlers = all, depositHeld = 0) =>
    html(
      <OrderPageView
        order={order}
        now={FIXTURE_NOW}
        handlers={handlers}
        depositHeld={depositHeld}
      />,
    );
  const count = (markup: string) => markup.split('data-testid="paid-too-much"').length - 1;

  it("a canceled order: once, in the notice, with both words", () => {
    const markup = page(canceledOrder);
    expect(count(markup)).toBe(1);
    expect(words(markup)).toContain("Paid too much THB 600.00");
    expect(words(markup)).not.toContain("credit");
  });

  it("any other order: once, in Payments", () => {
    const paid = { ...returnedOrder, payments: { ...returnedOrder.payments, credit: 75000 } };
    expect(count(page(paid))).toBe(1);
    expect(words(page(paid))).toContain("Paid too much THB 750.00");
    expect(count(page(returnedOrder))).toBe(0);
  });

  it("after Refund or Keep: nothing of it is left", () => {
    const settled = {
      ...canceledOrder,
      payments: { ...canceledOrder.payments, credit: 0 },
      cancel: { ...canceledOrder.cancel!, credit: 0 },
    };
    expect(words(page(settled))).not.toMatch(/Paid too much|Keep the money/);
  });

  it("a canceled order with its deposit still in the till says so, and gives it back", () => {
    const t = words(page(canceledOrder, all, 200000));
    expect(t).toContain("The deposit of THB 2,000.00 is still with the shop.");
    expect(t).toContain("Give the deposit back");
    expect(words(page(canceledOrder))).not.toContain("still with the shop");
  });

  it("canceled without a reason: when and by whom, no made-up reason", () => {
    const cancel = { ...canceledOrder.cancel!, by: "shop" as const, reason: "shop_request" as const };
    const t = words(page({ ...canceledOrder, cancel }));
    expect(t).toMatch(/Canceled [^.]*\d\d:\d\d\. Recorded by Ploy\./);
    expect(t).not.toContain("shop request");
  });

  it("the money kept: named so in Payments and in History, without a method", () => {
    const entry = { ...canceledOrder.payments.entries[0], id: "k", kind: "credit_write_off" as const, method: "other" as const };
    const t = words(page({ ...canceledOrder, payments: { ...canceledOrder.payments, credit: 0, entries: [entry] } }));
    expect(t).toContain("Money kept");
    expect(t).not.toContain("Other");
    expect(en.OrderActions.history.event.credit_write_off).toBe("Money kept");
  });

  it("kept money that a restore counts again: its own words, without a method; any other reversal as before", () => {
    const entry = { ...canceledOrder.payments.entries[0], id: "k", kind: "reversal" as const, method: "other" as const };
    const shown = (recordedBy: string | null, locale: "en" | "th" = "en") =>
      words(html(<OrderPageView order={{ ...canceledOrder, payments: { ...canceledOrder.payments, credit: 0, entries: [{ ...entry, recordedBy }] } }} now={FIXTURE_NOW} timeStepMinutes={30} />, locale));
    expect(shown("Ploy")).toContain("Kept money counts again");
    expect(shown("Ploy")).not.toContain("Other");
    expect(shown("Ploy", "th")).toContain(th.OrderPage.payments.keptBack);
    expect(shown(null)).toContain("Reversal · Other");
  });

  it("no word about writing off is left on the order page or its settings", () => {
    for (const part of [en.OrderPage, en.OrderActions, en.Settings.orders])
      expect(JSON.stringify(part)).not.toMatch(/writ(e|ten)( it)? off/i);
    expect(en.Settings.orders.permissions.staff_can_write_off_credit).toBe("Keep the money");
  });
});

describe("the reason, if they want to give one", () => {
  const event = (at: string, by: string | null, name: string, more = {}) => ({
    at,
    event: name,
    by,
    detail: { ...(name === "cancel" ? { cancelled_by: "shop", cancel_reason: "shop_request" } : {}), ...more },
  });
  const history = (events: ReturnType<typeof event>[], cancelNote: string | null) =>
    words(html(<HistoryCard events={events} cancelNote={cancelNote} currency="THB" timeZone="Asia/Bangkok" />));

  it("one line in the window, never required, at most 500 characters", () => {
    const markup = form({});
    const input = /<input[^>]*type="text"[^>]*>/.exec(markup)![0];
    expect(words(markup)).toContain("Reason, if you want to give one");
    expect(input).toContain('placeholder="For example: flight moved, no-show"');
    expect(input).toMatch(/maxLength="500"/i);
    expect(input).not.toMatch(/ required/);
    expect(words(form({}, "th"))).toContain("เหตุผล หากต้องการระบุ");
  });

  it("the canceled order shows it as text, never as markup; without one, no line", () => {
    const page = (note: string | null) =>
      html(<OrderPageView order={{ ...canceledOrder, cancel: { ...canceledOrder.cancel!, note } }} now={FIXTURE_NOW} timeStepMinutes={30} />);
    const markup = page("Flight moved <b>twice</b>");
    expect(markup).toContain("Reason: Flight moved &lt;b&gt;twice&lt;/b&gt;");
    expect(page(null)).not.toContain('data-testid="cancel-note"');
  });

  it("History says it at the last cancel only", () => {
    const events = [
      event("2026-11-20T03:00:00Z", "Ploy", "cancel"),
      event("2026-11-21T03:00:00Z", "Ploy", "restore"),
      event("2026-11-22T03:00:00Z", "Nok", "cancel"),
      event("2026-11-23T03:00:00Z", "Nok", "refund", { source: "staff" }),
    ];
    const t = history(events, "Flight moved");
    expect(t.split("Flight moved")).toHaveLength(2);
    // Newest first: the refund, then this cancel, before the restore.
    expect(t.indexOf("Flight moved")).toBeLessThan(t.indexOf(en.OrderActions.history.event.restore));
    expect(history(events, null)).not.toContain('"');
  });

  it("History names kept money that a restore counts again", () => {
    const at = "2026-11-21T03:00:00Z";
    expect(history([event(at, "Ploy", "reversal", { source: "staff" })], null)).toContain(
      "Kept money counts again",
    );
    expect(history([event(at, null, "reversal", { source: "provider" })], null)).toContain("Reversal");
  });

  it("History tells a booking reserved again from one back as a draft", () => {
    const at = "2026-11-21T03:00:00Z";
    expect(history([event(at, "Ploy", "restore", { status: "booked" })], null)).toContain(
      "Restored and reserved",
    );
    expect(history([event(at, "Ploy", "restore")], null)).toContain("Restored as draft");
  });
});
