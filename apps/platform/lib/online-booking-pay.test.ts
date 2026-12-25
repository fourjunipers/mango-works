import { describe, expect, it } from "vitest";
import { ruleField } from "./booking-rules";
import { nobodyCanPay, onlineBookingErrorKey, payChoice, readOnlineBookingForm } from "./online-booking";

const loc = "10000000-0000-4000-8000-000000000001";
const filled = { buffer_after_hours: "24", [ruleField.location(loc, "min_notice_hours")]: "24" };
const read = (values: Record<string, string>) =>
  readOnlineBookingForm((name) => ({ ...filled, ...values })[name] ?? "", [{ id: loc }], true);
const pays = (values: Record<string, string>) => {
  const answer = read(values);
  if (!answer.ok) return answer.errors;
  const { pay_now, pay_share_bp } = answer.payload;
  return { pay_now, pay_share_bp };
};

describe("Settings › Online booking: what the customer pays when booking", () => {
  it("a percentage goes with its number, in hundredths of a percent; the two others go alone", () => {
    expect(pays({ pay_now: "share", pay_percent: "10" })).toEqual({ pay_now: "share", pay_share_bp: 1000 });
    for (const pay_now of ["nothing", "all"]) {
      const answer = read({ pay_now, pay_percent: "10" });
      expect(answer.ok && answer.payload).toMatchObject({ pay_now });
      expect(answer.ok && "pay_share_bp" in answer.payload).toBe(false);
    }
  });

  it("1 to 99, whole: anything else is said beside the box", () => {
    expect(pays({ pay_now: "share", pay_percent: "1" })).toMatchObject({ pay_share_bp: 100 });
    expect(pays({ pay_now: "share", pay_percent: "99" })).toMatchObject({ pay_share_bp: 9900 });
    for (const pay_percent of ["", "0", "100", "10.5", "-1", "ten"])
      expect(pays({ pay_now: "share", pay_percent }), pay_percent).toEqual({ pay_percent: "onlineBookingPercent" });
  });

  it("a choice that isn't one is nothing", () => {
    expect(pays({ pay_now: "deposit" })).toEqual({ pay_now: "nothing", pay_share_bp: undefined });
  });

  it("the form starts at what is stored; without a payment account at Nothing, and 10 is only a suggestion", () => {
    expect(payChoice({ pay_now: "share", pay_share_bp: 2500, can_pay: true })).toEqual({ choice: "share", percent: "25" });
    expect(payChoice({ pay_now: "all", pay_share_bp: null, can_pay: true })).toEqual({ choice: "all", percent: "10" });
    expect(payChoice({ pay_now: "share", pay_share_bp: 2500, can_pay: false })).toEqual({ choice: "nothing", percent: "25" });
  });

  it("payment is asked for and nobody can pay any more: the page takes no booking, and Settings says so", () => {
    const pay = (pay_now: string, can_pay: boolean) => nobodyCanPay({ pay_now, pay_share_bp: pay_now === "share" ? 1000 : null, can_pay });
    expect([pay("share", false), pay("all", false)]).toEqual([true, true]);
    expect([pay("nothing", false), pay("share", true), pay("all", true)]).toEqual([false, false, false]);
  });

  it("the database's refusal, in words", () => {
    expect(onlineBookingErrorKey({ code: "P0001", message: "no_payment_account" })).toBe("onlineBookingNoPayments");
  });
});
