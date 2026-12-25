import "server-only";
import { createPublicClient } from "@mango/db/public";
import { paymentsFor, type PaymentAccount, type Payments } from "@mango/payments";
import { sendSoon } from "@/lib/outbox/soon";
import { paymentsConfig, type PaymentsConfig } from "./config";
import { doorsOf, type Doors, type PaymentsDb } from "./doors";
import { reportTrouble, type Report } from "./report";

/** What every part of the engine works with. Tests bring their own. */
export type Engine = {
  config: PaymentsConfig;
  doors: Doors;
  paymentsFor: (account: PaymentAccount) => Payments;
  report: Report;
  /** A payment has just booked an order: its mails leave now. */
  booked?: () => void;
};

/** Null while the site has no settings for it: then nothing is there. */
export function paymentEngine(): Engine | null {
  const config = paymentsConfig();
  if (!config) return null;
  const db = createPublicClient().schema("public") as unknown as PaymentsDb;
  return { config, doors: doorsOf(db, config.dbSecret), paymentsFor, report: reportTrouble, booked: sendSoon };
}
