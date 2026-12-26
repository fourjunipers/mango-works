import "server-only";
import { after } from "next/server";
import { paymentsConfig } from "./config";

/**
 * closeStalePages() for one order, once the answer has gone to the staff
 * member's screen. Whatever goes wrong here goes wrong here alone: the timer
 * does it within five minutes. Every order action comes by, so the engine and
 * the providers' code are loaded only when there is something to do.
 */
export function closeStaleSoon(tenantId: string, orderId: string): void {
  try {
    if (!paymentsConfig()) return;
    after(async () => {
      try {
        const [{ paymentEngine }, { closeStalePages }] = await Promise.all([import("./engine"), import("./link")]);
        const engine = paymentEngine();
        if (engine) await closeStalePages(engine, { tenantId, orderId });
      } catch (cause) {
        failed(cause);
      }
    });
  } catch (cause) {
    failed(cause);
  }
}

const failed = (cause: unknown) =>
  console.error(`payments: closing a link's page: ${cause instanceof Error ? cause.message : "failed"}`);
