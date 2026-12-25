import "server-only";
import type { PageDeps } from "@mango/booking/booking-page";
import type { PagePay } from "@mango/booking/page-pay";
import { bookingPageConfig } from "./booking-page-config";
import { paymentEngine, type Engine } from "./payments/engine";
import { accountOf, lookAtPage } from "./payments/look";
import { openPaymentPage } from "./payments/open";

/**
 * What the booking page's calls work with, or null where booking pages are
 * closed. Without the payment engine's settings a shop that takes payment when
 * booking takes no booking at all; one that takes nothing is as before.
 */
export function bookingPageDeps(): PageDeps | null {
  const config = bookingPageConfig();
  if (!config) return null;
  const engine = paymentEngine();
  return { ...config, pay: engine && payingWith(engine) };
}

/** Read on the provider's page, above the sum. */
const TITLE = { en: (code: string) => `Booking ${code}`, th: (code: string) => `การจอง ${code}` };
const CLOSED = ["expired", "canceled", "failed"];

/** The booking page's three wishes, granted by the payment engine. */
export function payingWith(engine: Engine): PagePay {
  return {
    async open({ tenantId, orderId, shareBp, currency, code, language, returnPath, backPath }) {
      const opened = await openPaymentPage(engine, {
        tenantId,
        orderId,
        kind: "payment",
        // Everything is what is open, to the last satang; a share is whole baht.
        ...(shareBp === 10_000 ? { part: "open" as const } : { part: "share" as const, share_bp: shareBp }),
        // PromptPay pays in baht and nothing else.
        methods: currency === "THB" ? ["promptpay", "card"] : ["card"],
        title: TITLE[language](code),
        returnPath,
        backPath,
        locale: language,
      });
      if (opened.ok) return { ok: true, address: opened.address };
      switch (opened.reason) {
        case "already_paid":
        case "being_paid":
          return { ok: false, reason: "look" };
        case "no_answer":
        case "try_again":
          return { ok: false, reason: "no_answer" };
        case "hold_too_short":
        case "order_closed":
          return { ok: false, reason: "too_late" };
        default:
          return { ok: false, reason: "failed" };
      }
    },

    async look(pageId) {
      await lookAtPage(engine, pageId);
    },

    // The card hold closes a page for cash in the same way: one closing for
    // both when the two are joined.
    async close(pageId) {
      const before = await lookAtPage(engine, pageId);
      if (!before.ok) return before.reason === "never_opened";
      if (!before.written) return false;
      if (before.standing.state !== "awaiting_customer") return CLOSED.includes(before.standing.state);
      await engine.paymentsFor(accountOf(before.page)).closePage(before.standing.ref);
      // Closed, paid in the last moment, or no answer: the books hear it now.
      const after = await lookAtPage(engine, pageId);
      return after.ok && after.written && CLOSED.includes(after.standing.state);
    },
  };
}
