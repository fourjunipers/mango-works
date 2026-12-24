/**
 * Extra charges typed by staff on the order page, and the mechanic's sheet:
 * rendered to HTML as order-page.test.tsx does (no DOM here). What happens
 * on a press is in lib/staff-charges.test.ts and e2e-built/handover.spec.ts.
 */
import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { UnitChargeView } from "@/components/maintenance/unit-charge";
import { refusalMessageKey, refusalReasons } from "@/lib/order-refusals";
import type { ChargeView, LineView, StaffChargeView } from "@/lib/order-view";
import { returnedOrder } from "@/lib/order-view-fixtures";
import { staffChargeReasons, type ChargeBike } from "@/lib/staff-charges";
import { useChargeFields } from "./charge-fields";
import { HistoryCard } from "./history-card";
import { OrderLines } from "./order-lines";
import { ChargesCard } from "./payments-card";
import { RefusalMessage } from "./refusal";
import { OrderSheet } from "./sheet";
import { AddChargeForm, RemoveChargeForm } from "./staff-charge";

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
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

const money = { currency: "THB", timeZone: "Asia/Bangkok" };
const AT = "2026-12-21T03:05:00Z"; // 10:05 in Bangkok
const nothing = () => {};

const staff: StaffChargeView = {
  reason: "damage",
  note: "Left mirror",
  plate: "1กข 4821",
  by: "Ploy",
  at: AT,
  hasMoney: false,
  removed: null,
};
const due = { kind: "due", dueAt: AT, when: "today", left: null } as const;
const charge = (more: Partial<ChargeView> = {}): ChargeView => ({
  id: "c1",
  kind: "staff_charge",
  name: { kind: "staff_charge" },
  dueAt: AT,
  total: 80_000,
  status: due,
  staff,
  ...more,
});

describe("Charges: an extra charge", () => {
  const card = (c: ChargeView, handlers = true, locale: "en" | "th" = "en") =>
    text(
      render(
        <ChargesCard
          charges={[c]}
          {...money}
          {...(handlers
            ? { onAdd: nothing, onRemove: nothing, onKeepFromDeposit: nothing }
            : {})}
        />,
        locale,
      ),
    );

  it("its reason, vehicle, note and who; to keep from the deposit, and to remove", () => {
    const t = card(charge());
    for (const words of [
      "Damage",
      "THB 800.00",
      "Due today",
      "1กข 4821",
      "Left mirror",
      "Added by Ploy, Dec 21, 10:05",
      "Add a charge",
      "Keep it from the deposit",
      "Remove this charge",
    ])
      expect(t).toContain(words);
    expect(t).not.toContain("Money is on this charge");
  });

  it("no vehicle out or back, no deposit held, or the order closed: no button", () => {
    const t = card(charge(), false);
    expect(t).toContain("Left mirror");
    for (const words of ["Add a charge", "Keep it", "Remove"]) expect(t).not.toContain(words);
  });

  it("the order's own credit paid it, wholly or partly: it can be removed, and nobody is sent to a refund", () => {
    const part = card(charge({ status: { ...due, left: 30_000 } }));
    const full = card(charge({ status: { kind: "paid", at: null, fromCredit: true } }));
    for (const t of [part, full]) {
      expect(t).toContain("Remove this charge");
      expect(t).not.toContain("gives the money back first");
    }
    expect(part).toContain("Keep it from the deposit");
    expect(full).not.toContain("Keep it from the deposit");
  });

  it("money on it, in part or in full, an overpayment that paid it by itself too: not to be removed, and why; only what is open can be kept from the deposit", () => {
    const paidOn = { ...staff, hasMoney: true };
    const part = card(charge({ staff: paidOn, status: { ...due, left: 30_000 } }));
    const full = card(charge({ staff: paidOn, status: { kind: "paid", at: null, fromCredit: true } }));
    for (const t of [part, full]) {
      expect(t).toContain("an owner or a manager gives the money back first");
      expect(t).not.toContain("Remove this charge");
    }
    expect(part).toContain("Keep it from the deposit");
    expect(full).not.toContain("Keep it from the deposit");
  });

  it("removed: still there, struck through, with who and why, and nothing more to do with it", () => {
    const c = charge({
      status: { kind: "void" },
      staff: { ...staff, removed: { by: "", at: "2026-12-21T04:00:00Z", why: "Typed twice" } },
    });
    const t = card(c);
    expect(t).toContain("Removed by No name yet, Dec 21, 11:00");
    expect(t).toContain("Typed twice");
    for (const words of ["Remove this charge", "Keep it", "Canceled"]) expect(t).not.toContain(words);
    expect(render(<ChargesCard charges={[c]} {...money} />)).toContain("line-through");
    expect(card(c, true, "th")).toContain("นำออกแล้ว");
  });

  it("void with a canceled order: Canceled, not removed by anybody", () => {
    const t = card(charge({ status: { kind: "void" } }), false);
    expect(t).toContain("Canceled");
    expect(t).not.toContain("Removed");
  });

  it("a charge read without its details still has a name", () => {
    expect(card(charge({ staff: undefined }), false)).toContain("Extra charge");
  });

  it("its line under the vehicle is named by the reason, never blank", () => {
    const line: LineView = {
      ...returnedOrder.rentals[0].lines[0],
      id: "l-extra",
      chargeId: "c1",
      kind: "fee",
      name: null,
      period: null,
      amount: 80_000,
    };
    const [first, ...others] = returnedOrder.rentals;
    const html = render(
      <OrderLines
        order={{
          ...returnedOrder,
          charges: [...returnedOrder.charges, charge()],
          rentals: [{ ...first, lines: [...first.lines, line] }, ...others],
        }}
      />,
    );
    const from = html.indexOf('data-testid="line-l-extra"');
    expect(from).toBeGreaterThan(-1);
    expect(text(`<${html.slice(from, from + 700)}`)).toMatch(/Damage/);
  });
});

describe("the sheets", () => {
  const bike = (n: number, to: string | null) => ({
    unitId: `u${n}`,
    handoverId: "h" + n,
    plate: `P-${n}`,
    name: "Honda Click",
    from: AT,
    to,
  });
  const add = (
    bikes: ChargeBike[],
    locale: "en" | "th" = "en",
    more: { lost?: boolean } = {},
  ) =>
    render(
      <AddChargeForm
        lost={false}
        {...more}
        bikes={bikes}
        {...money}
        pending={false}
        onClose={nothing}
        onConfirm={nothing}
      />,
      locale,
    );
  const vehicles = (html: string) =>
    [...html.matchAll(/<input[^>]*name="charge-vehicle"[^>]*>/g)].map(([tag]) => tag);

  it("one vehicle is chosen already; of two, each with its plate and dates, none is", () => {
    const one = vehicles(add([bike(1, null)]));
    expect(one).toHaveLength(1);
    expect(one[0]).toContain("checked");
    const html = add([bike(1, "2026-12-22T03:05:00Z"), bike(2, null)]);
    expect(vehicles(html)).toHaveLength(2);
    expect(vehicles(html).join()).not.toContain("checked");
    expect(text(html)).toContain("P-1 Dec 21, 10:05 to Dec 22, 10:05");
    expect(text(html)).toContain("P-2 Out now, since Dec 21, 10:05");
  });

  it("two of one model with neither plate nor label: told apart by their place under Lines", () => {
    const bare = (n: number) => ({ ...bike(n, null), plate: null, line: n });
    const t = text(add([bare(1), bare(2)]));
    expect(t).toContain("Honda Click No plate, number 1 under Lines");
    expect(t).toContain("Honda Click No plate, number 2 under Lines");
    expect(text(add([bare(1), bare(2)], "th"))).toContain("ไม่มีทะเบียน คันที่ 2 ในรายการ");
  });

  it("opened again after an answer was lost: said in the new sheet too, before another is added", () => {
    const words = "look under Charges before you add it again";
    expect(text(add([bike(1, null)], "en", { lost: true }))).toContain(words);
    expect(text(add([bike(1, null)]))).not.toContain(words);
  });

  it("a sheet that is sending and must not be closed: its Close is off", () => {
    const sheet = (locked: boolean) =>
      render(
        <OrderSheet open locked={locked} onClose={nothing} title="x">
          y
        </OrderSheet>,
      );
    expect(sheet(true)).toMatch(/<button[^>]*disabled=""[^>]*>Close/);
    expect(sheet(false)).not.toMatch(/disabled=""/);
  });

  it("five reasons, the amount in the order's currency, a note, and one line on what it does; no VAT", () => {
    const t = text(add([bike(1, null)]));
    for (const r of staffChargeReasons) expect(t).toContain(en.StaffCharges.reason[r]);
    expect(t).toContain("Amount (THB)");
    expect(t).toContain("This is added to what the customer owes.");
    expect(t).not.toMatch(/VAT|tax/i);
    expect(text(add([bike(1, null)], "th"))).not.toMatch(/StaffCharges\.|VAT|ภาษี/);
  });

  it("only the button saves: neither sheet has a submit button, so Enter in a box sends nothing", () => {
    const remove = render(
      <RemoveChargeForm
        charge={charge()}
        {...money}
        pending={false}
        onClose={nothing}
        onConfirm={nothing}
      />,
    );
    for (const html of [add([bike(1, null)]), remove]) expect(html).not.toContain('type="submit"');
    expect(text(remove)).toContain("Damage · THB 800.00");
    expect(remove).toMatch(/<button[^>]*disabled[^>]*>Remove charge/);
  });
});

describe("the mechanic's sheet", () => {
  type View = Omit<ComponentProps<typeof UnitChargeView>, "fields">;
  function Sheet(props: View) {
    return <UnitChargeView {...props} fields={useChargeFields(props.currency)} />;
  }
  const sheet = (more: Partial<View>, locale: "en" | "th" = "en") =>
    render(
      <Sheet
        {...money}
        target={{ ok: true, state: "out", since: AT, handover_id: "h1" }}
        refusal={null}
        saved={false}
        sending={false}
        ready={false}
        onAgain={nothing}
        onClose={nothing}
        onSave={nothing}
        {...more}
      />,
      locale,
    );

  it("out now, or came back, and since when; what for, how much and a note", () => {
    expect(text(sheet({}))).toContain("Out now, since Dec 21, 10:05");
    expect(
      text(sheet({ target: { ok: true, state: "returned", since: AT, handover_id: "h1" } })),
    ).toContain("Came back Dec 21, 10:05");
    expect(text(sheet({}))).toContain("Lost item");
    expect(sheet({})).not.toContain('type="submit"');
    expect(text(sheet({}, "th"))).toContain("อยู่กับลูกค้าตั้งแต่");
  });

  it("then only Saved: no amount, no order", () => {
    expect(text(sheet({ saved: true }))).toBe("Saved Close");
  });

  it("changed hands: said, the new hand-over under it, and the boxes still there", () => {
    const t = text(
      sheet({
        refusal: { ok: false, reason: "handover_changed" },
        target: { ok: true, state: "out", since: "2026-12-23T03:00:00Z", handover_id: "h2" },
      }),
    );
    expect(t.indexOf("changed hands")).toBeGreaterThan(-1);
    expect(t.indexOf("Out now, since Dec 23, 10:00")).toBeGreaterThan(t.indexOf("changed hands"));
    expect(t).toContain("Amount (THB)");
  });

  it("changed hands: what to do when it was for the rental before", () => {
    const changed = { ok: false as const, reason: "handover_changed" };
    expect(text(sheet({ refusal: changed }))).toContain("If it was for the rental before, ask the staff.");
    expect(text(sheet({ refusal: changed }, "th"))).toContain("โปรดแจ้งพนักงาน");
  });

  it("changed hands, and the new hand-over couldn't be read, or is being read again: nothing was saved, and no time below is spoken of", () => {
    for (const target of [{ ok: false as const, reason: "no_answer" }, null]) {
      const t = text(sheet({ refusal: { ok: false, reason: "handover_changed" }, target }));
      expect(t).toContain("changed hands");
      expect(t).toContain("Nothing was saved.");
      expect(t).not.toContain("time below");
      expect(t).not.toContain("Nothing was sent");
    }
  });

  it("while it sends, it can't be left: Back is off as Save is", () => {
    const html = sheet({ sending: true, ready: true });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Back/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Save charge/);
    expect(sheet({ ready: true })).not.toMatch(/disabled=""/);
  });

  it("changed hands and nobody has it now: only that is said, never a time below that is not there", () => {
    const t = text(
      sheet({
        refusal: { ok: false, reason: "handover_changed" },
        target: { ok: false, reason: "not_rented" },
      }),
    );
    expect(t).toContain("nobody to charge");
    expect(t).not.toContain("time below");
  });

  it("nobody to charge, and a last rental that is closed: in words, that nothing was saved, and nothing can be, whatever is typed", () => {
    for (const [reason, words] of [
      ["not_rented", "nobody to charge"],
      ["ask_owner_or_manager", "Ask an owner or a manager"],
    ]) {
      // Everything needed is typed: it is the hand-over that is missing.
      const html = sheet({ target: { ok: false, reason }, ready: true });
      expect(text(html)).toContain(words);
      expect(text(html)).toContain("Nothing was saved.");
      expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Save charge/);
    }
  });

  it("the read had no answer: nothing was sent, so it never says it may have been saved", () => {
    const t = text(sheet({ target: { ok: false, reason: "no_answer" } }));
    expect(t).toContain("Nothing was sent.");
    expect(t).toContain("Try again");
    expect(t).not.toContain("may have been saved");
  });
});

describe("refusals and History in words", () => {
  const refusal = (reason: string, action: "add_charge" | "void_charge" | "unit_charge") =>
    text(
      render(
        <RefusalMessage refusal={{ ok: false, reason, max: 1_000_000_000 }} action={action} {...money} />,
      ),
    );

  it("a lost answer says it may have been saved and that pressing again is safe; a removal asks for its own reason", () => {
    expect(refusal("no_answer", "add_charge")).toContain("look at the order");
    expect(refusal("no_answer", "add_charge")).toContain("never adds it twice");
    // The mechanic has no order to look at.
    for (const reason of ["no_answer", "key_reused", "not_found"])
      expect(refusal(reason, "unit_charge"), reason).not.toMatch(/order/i);
    expect(refusal("reason_needed", "void_charge")).toBe(
      "Say why the charge is removed. Nothing was changed.",
    );
    expect(refusal("invalid_amount", "add_charge")).toContain("THB 10,000,000.00");
    expect(refusal("has_payments", "void_charge")).toContain(
      "An owner or a manager must give the money back first",
    );
  });

  it("the sheet was closed before its answer was lost: its key is gone, so the page never promises that pressing again is safe", () => {
    const closed = (locale: "en" | "th") =>
      text(
        render(
          <RefusalMessage refusal={{ ok: false, reason: "no_answer" }} action="add_charge" closed {...money} />,
          locale,
        ),
      );
    expect(closed("en")).toBe(
      "No answer came back. The charge may have been saved: look under Charges before you add it again.",
    );
    expect(closed("th")).toBe(th.OrderActions.refusal.no_answer_add_charge_closed);
  });

  it("every reason under every action has its words in both languages", () => {
    for (const action of ["add_charge", "void_charge", "unit_charge"] as const)
      for (const reason of refusalReasons) {
        const key = refusalMessageKey(reason, { action });
        expect(en.OrderActions.refusal, key).toHaveProperty(key);
        expect(th.OrderActions.refusal, key).toHaveProperty(key);
      }
  });

  it("History: added and removed, with the reason in words and the charge's total", () => {
    const events = ["add_staff_charge", "void_staff_charge"].map((event) => ({
      at: AT,
      event,
      by: "Ploy",
      detail: { reason: "lost_item", amount: 80_000, charge_id: "c1" },
    }));
    const t = text(render(<HistoryCard events={events} {...money} />));
    expect(t).toContain("Extra charge added · THB 800.00 · Lost item");
    expect(t).toContain("Extra charge removed · THB 800.00 · Lost item");
    expect(t).not.toContain("lost_item");
    expect(text(render(<HistoryCard events={events} {...money} />, "th"))).toContain("ของหาย");
  });
});
