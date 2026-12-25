import "server-only";
import * as Sentry from "@sentry/nextjs";

/**
 * What must reach the error mail. A code and our own page's id, nothing else:
 * no amount, no name, nothing a provider or the database said. Each page is
 * an issue of its own, so that a second one mails again.
 */
export type Trouble = { what: string; detail?: string; pageId?: string };
export type Report = (trouble: Trouble) => void;

export class PaymentTrouble extends Error {
  constructor({ what, detail, pageId }: Trouble) {
    super(["Payments", what, detail, pageId && `page ${pageId}`].filter(Boolean).join(": "));
    this.name = "PaymentTrouble";
  }
}

export const reportTrouble: Report = (trouble) => {
  Sentry.captureException(new PaymentTrouble(trouble), {
    fingerprint: ["payments", trouble.what, trouble.detail ?? "", trouble.pageId ?? ""],
  });
};
