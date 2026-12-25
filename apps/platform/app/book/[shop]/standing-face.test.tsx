/**
 * Screen 3 after paying, as it is drawn: each face of a booking that was paid,
 * is being paid or wasn't, in English and in Thai. The way there and back is
 * e2e-built/booking-page-pay.spec.ts's.
 */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PageStanding } from "@mango/booking/page-pay";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import { Sums } from "./done";
import { StandingFace } from "./standing-face";

vi.mock("server-only", () => ({}));

const place = { address: "1 Test Road", maps_url: null, phone: null, whatsapp: "+66800000000" };
const draw = (standing: PageStanding, more: { slow?: boolean; locale?: "en" | "th" } = {}) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={more.locale ?? "en"} messages={more.locale === "th" ? th : en} timeZone="UTC">
      <StandingFace standing={standing} slow={more.slow ?? false} currency="THB" place={place} />
    </NextIntlClientProvider>,
  );
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const booked: PageStanding = {
  state: "booked", code: "K7M2QX", bike: "Honda Click 125", bikes: 1, from: "2027-01-14T10:00", to: "2027-01-19T10:00",
  total: "160000", now: "16000", rest: "144000", deposit: "200000", bring: "344000",
};

describe("the faces after paying", () => {
  it("booked: the code, what is paid and what is still to pay", () => {
    const said = text(draw(booked));
    expect(said).toContain("Booked");
    expect(said).toContain("K7M2QX");
    expect(said).toContain("Total ฿1,600 Paid now ฿160 Rental still to pay ฿1,440 Deposit, given back at return ฿2,000 Due at pickup ฿3,440");
  });
  it("another amount arrived: what arrived is what is said", () => {
    expect(text(draw({ ...booked, now: "10000", rest: "150000", bring: "350000" } as PageStanding))).toContain(
      "Paid now ฿100 Rental still to pay ฿1,500",
    );
  });
  it("nothing was paid yet: said so, with the two ways on, and never that money is on its way", () => {
    const html = draw({ state: "waiting", code: "K7M2QX" }, { slow: true });
    expect(text(html)).toContain("Nothing was paid yet");
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(text(html)).toContain("Go to payment");
    expect(text(html)).toContain("Start again");
    expect(text(html)).not.toMatch(/checking|pay again|longer than usual/);
  });
  it("don't pay again: only when the provider says that money is on its way", () => {
    expect(text(draw({ state: "checking", code: "K7M2QX" }))).toContain("We are checking your payment. Please don't pay again.");
    const asking = draw({ state: "asking", code: "K7M2QX" });
    expect(text(asking)).toContain("We are checking your payment.");
    expect(text(asking)).not.toContain("pay again");
    expect(asking).not.toContain("<button");
  });
  it("nothing was paid, where there is no page to go back to: said here, with WhatsApp", () => {
    const html = draw({ state: "not_paid" });
    expect(text(html)).toContain("Nothing was paid, and nothing is booked.");
    expect(html).toContain("https://wa.me/66800000000");
  });
  it("changed by the shop since: not Booked, and WhatsApp", () => {
    const html = draw({ state: "changed", code: "K7M2QX" });
    expect(text(html)).toContain("The shop has changed this booking.");
    expect(text(html)).not.toContain("Booked");
    expect(html).toContain("https://wa.me/");
  });
  it("still checking after two minutes: the code and an email", () => {
    for (const state of ["asking", "checking"] as const) {
      expect(text(draw({ state, code: "K7M2QX" }))).not.toContain("K7M2QX");
      expect(text(draw({ state, code: "K7M2QX" }, { slow: true }))).toContain(
        "This takes longer than usual. We will email you. Your code is K7M2QX.",
      );
    }
  });
  it("too late: what was paid, that the shop gives it back, and WhatsApp", () => {
    const html = draw({ state: "too_late", code: "K7M2QX", now: "16000" });
    expect(text(html)).toContain(
      "Your payment of ฿160 came too late, and the bike is no longer held. The shop gives the money back. Write to us on WhatsApp.",
    );
    expect(html).toContain("https://wa.me/66800000000");
    expect(text(html)).not.toContain("Booked");
  });
  it("canceled since: said, and WhatsApp", () => {
    const html = draw({ state: "canceled", code: "K7M2QX" });
    expect(text(html)).toContain("This booking was canceled.");
    expect(html).toContain("https://wa.me/");
  });
  it("in Thai too: no English word of ours, no missing one", () => {
    const faces: PageStanding[] = [booked, { state: "waiting", code: "K7M2QX" }, { state: "changed", code: "K7M2QX" }, { state: "not_paid" }, { state: "checking", code: "K7M2QX" }, { state: "too_late", code: "K7M2QX", now: "16000" }, { state: "canceled", code: "K7M2QX" }];
    for (const face of faces) {
      const said = text(draw(face, { locale: "th", slow: true }));
      expect(said).not.toMatch(/Book\.|payment|Nothing|Start|changed|Paid|Due|Deposit|canceled/);
      expect(said).toMatch(/[ก-๙]/);
    }
  });
});

describe("the sums", () => {
  const sums = (value: Parameters<typeof Sums>[0]["sums"]) =>
    text(renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <Sums sums={value} money={(minor) => `${Number(minor) / 100}`} />
      </NextIntlClientProvider>,
    ));
  it("nothing paid now: as they always were", () => {
    const said = sums({ total: "160000", deposit: "200000", bring: "360000" });
    expect(said).not.toContain("Paid now");
    expect(said).toContain("3600");
    expect(sums({ total: "160000", deposit: "0", bring: "160000" })).toBe("Total 1600");
  });
  it("paid now, no deposit: what is due is said once", () => {
    expect(sums({ total: "160000", deposit: "0", bring: "144000", now: "16000", rest: "144000" })).toBe(
      "Total 1600 Paid now 160 Due at pickup 1440",
    );
  });
  it("everything paid now: nothing of the rental is left", () => {
    expect(sums({ total: "160000", deposit: "200000", bring: "200000", now: "160000", rest: "0" })).toBe(
      "Total 1600 Paid now 1600 Rental still to pay 0 Deposit, given back at return 2000 Due at pickup 2000",
    );
  });
});
