import "server-only";
import { createHmac } from "node:crypto";
import { headers } from "next/headers";
import { clientAddressKey } from "@mango/core/client-address";
import type { PaymentsConfig } from "./config";

/**
 * Who opens a payment link or presses "Pay", for the counts of the database
 * (payment_link_limits(), where the numbers stand): the address the host saw
 * the connection come from, as a keyed hash, as the rental agreement's link
 * sends it. The address itself goes nowhere.
 */
export async function payingVisitor(config: Pick<PaymentsConfig, "dbSecret">): Promise<string> {
  return createHmac("sha256", Buffer.from(config.dbSecret, "hex"))
    .update(`mango-works payment link address v1\n${clientAddressKey(await headers())}`)
    .digest("hex");
}
