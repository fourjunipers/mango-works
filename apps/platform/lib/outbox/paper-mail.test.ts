import { describe, expect, it } from "vitest";
import { paperKinds } from "@/lib/papers-kinds";
import { wordMessage } from "./wording";

const facts = {
  order_id: "o",
  document_id: "d",
  order_number: 1042,
  paper: "RC",
  code: "RC-2035-00007",
  date: "2035-03-24",
  total: "150000",
  currency: "THB",
};
const word = (over: Record<string, unknown> = {}, more: Record<string, unknown> = {}) =>
  wordMessage({
    kind: "paper",
    shop_name: "Riverside Rentals",
    language: "en",
    reply_to: "shop@example.test",
    payload: { ...facts, ...over },
    ...more,
  });

describe("a paper by email, in words", () => {
  it("names the paper, the amount and the date, and says that it is attached", () => {
    const mail = word();
    expect(mail.subject).toBe("Your receipt RC-2035-00007 from Riverside Rentals");
    expect(mail.text).toMatch(/Thank you for your payment of .*1,500.* on 24 Mar 2035\. Your receipt is attached\./);
    expect(mail.text).toContain("Order #1042");
    expect(mail.text).toContain("Sent on behalf of Riverside Rentals.");
  });
  it("in Thai for a Thai reader", () => {
    const mail = word({}, { language: "th-TH" });
    expect(mail.subject).toBe("ใบเสร็จรับเงินเลขที่ RC-2035-00007 จาก Riverside Rentals");
    expect(mail.text).toMatch(/ขอบคุณสำหรับการชำระเงิน .*1,500.* ใบเสร็จรับเงินอยู่ในไฟล์แนบ/);
  });
  it("a currency without decimals is not divided", () => {
    expect(word({ currency: "JPY", total: "1500" }).text).toMatch(/1,500/);
  });
  it.each(paperKinds)("%s has words of its own in both languages, none missing", (paper) => {
    for (const language of ["en", "th"]) {
      const mail = word({ paper }, { language });
      expect(mail.subject).toContain("RC-2035-00007");
      expect(mail.subject + mail.text).not.toContain("Emails.");
    }
  });
  it("only a payment is thanked for: money given back is not", () => {
    for (const paper of ["CN", "RF", "DR"]) expect(word({ paper }).text).not.toMatch(/thank you/i);
  });
  it("an unknown paper is not guessed at", () => {
    expect(() => word({ paper: "XX" })).toThrow();
  });
  it("the signed agreement", () => {
    const mail = wordMessage({
      kind: "agreement",
      shop_name: "Riverside Rentals",
      language: null,
      reply_to: null,
      payload: { order_id: "o", agreement_id: "a", order_number: 1042 },
    });
    expect(mail.subject).toBe("Your rental agreement with Riverside Rentals");
    expect(mail.text).toContain("Your signed rental agreement is attached.");
  });
  it("a shop's name can't add a line to the subject", () => {
    expect(word({}, { shop_name: "A\r\nBcc: x@example.test" }).subject).not.toMatch(/[\r\n]/);
  });
});
