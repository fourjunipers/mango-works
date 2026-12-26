/** The window "Payment link", rendered to HTML: what each state says, in both languages. */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import type { LinkState, ShownLink } from "@/lib/payments/link-shown";
import { PaymentLinkFace, standsNow, type Face } from "./payment-link-window";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/[tenant]/payments/link-actions", () => ({}));

const link = (state: LinkState = "pay", more: Partial<ShownLink> = {}): ShownLink => ({
  id: "l", part: "open", state, amount: 105_000, endsAt: "2027-01-25T07:00:00Z",
  address: "https://site.test/pay/link/x", qr: "<svg></svg>", ...more,
});
const nothing = () => {};
function html(face: Face, locale: "en" | "th" = "en", trouble: Parameters<typeof PaymentLinkFace>[0]["trouble"] = null) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : th} timeZone="UTC" onError={(e) => { throw e; }}>
      <PaymentLinkFace face={face} shop="Shop" currency="THB" timeZone="Asia/Bangkok" busy={null} trouble={trouble}
        onMake={nothing} onWithdraw={nothing} onChoose={nothing} onLook={nothing} onDone={nothing} />
    </NextIntlClientProvider>,
  );
}
const text = (...args: Parameters<typeof html>) =>
  html(...args).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const offer = { currency: "THB", open: 117_000, total: 130_000, paid: 13_000, link: null };

describe("the window", () => {
  it("a link to pay: the amount, the code, until when, and what can be done", () => {
    const said = text({ face: "link", link: link() });
    expect(said).toContain("1,050.00");
    expect(said).toContain("Until 25 Jan, or until it is paid".replace("25 Jan", "Jan 25"));
    for (const word of ["Copy link", "Another amount", "Withdraw"]) expect(said).toContain(word);
    expect(html({ face: "link", link: link() })).toContain('aria-label="QR code of the payment link"');
  });
  it("paid: green, and nothing more to withdraw", () => {
    const page = html({ face: "link", link: link("paid") });
    expect(page).toContain("bg-leaf-soft");
    expect(text({ face: "link", link: link("paid") })).toBe("Paid Done");
  });
  it("nothing to pay, checking, over", () => {
    expect(text({ face: "link", link: link("nothing", { amount: 0 }) })).toMatch(/^Nothing to pay right now\./);
    expect(text({ face: "link", link: link("checking") })).toMatch(/^The bank is checking a payment\. Please don't take it again\./);
    expect(html({ face: "link", link: link("checking") })).not.toContain("<svg");
    expect(text({ face: "link", link: link("over") })).toBe("This link has ended. New link");
  });
  it("the choice: everything open first; said only when a link is out: the old one ends", () => {
    expect(text({ face: "choose", offer })).toBe(
      "How much? Everything that is open THB 1,170.00 A percentage Another amount Make the link");
    expect(text({ face: "choose", offer: { ...offer, link: link() } })).toContain("The link you sent before stops working.");
  });
  it("every refusal and every face has its words in Thai and English", () => {
    for (const locale of ["en", "th"] as const) {
      for (const reason of Object.keys(en.PaymentLink.refused) as (keyof typeof en.PaymentLink.refused)[]) {
        expect(text({ face: "refused", reason }, locale)).not.toBe("");
        expect(text({ face: "choose", offer }, locale, { reason })).not.toBe("");
      }
      for (const state of ["pay", "checking", "paid", "nothing", "over"] as const)
        expect(text({ face: "link", link: link(state) }, locale)).not.toBe("");
    }
  });
});

describe("an answer that comes late", () => {
  const now = (state: LinkState) => ({ ok: true as const, state, amount: 5, endsAt: "2027-01-01T00:00:00Z" });
  const state = (face: Face) => (face.face === "link" ? face.link.state : face.face);
  it("paid stays paid, over stays over unless it was paid, and another link's answer changes nothing", () => {
    expect(state(standsNow({ face: "link", link: link("paid") }, "l", now("pay")))).toBe("paid");
    expect(state(standsNow({ face: "link", link: link("over") }, "l", now("pay")))).toBe("over");
    expect(state(standsNow({ face: "link", link: link("over") }, "l", now("paid")))).toBe("paid");
    expect(state(standsNow({ face: "link", link: link() }, "l", now("paid")))).toBe("paid");
    expect(state(standsNow({ face: "link", link: link() }, "other", now("paid")))).toBe("pay");
  });
});
