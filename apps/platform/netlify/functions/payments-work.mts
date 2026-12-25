// The payment timer's schedule (card-payments.md §2, step 5). Every five
// minutes it asks the app's route /api/payments/work to look at every payment
// that is still open. It runs on the published site only; elsewhere "Check
// now" does it.
//
// While PAYMENTS_DB_SECRET is not set (payments are off) it returns at once
// and calls nothing. The password it sends is derived from that secret, the
// way lib/payments/config.ts timerPassword() derives it; the secret itself is
// never sent and never logged.
import { createHmac } from "node:crypto";

export default async function paymentsWork() {
  const secret = process.env.PAYMENTS_DB_SECRET?.trim();
  if (!secret || !/^[0-9a-f]{64}$/.test(secret)) {
    console.log("Payments are off: nothing done");
    return;
  }
  const site = process.env.URL;
  if (!site) throw new Error("URL not set");
  const password = createHmac("sha256", Buffer.from(secret, "hex"))
    .update("mango-works payments timer v1")
    .digest("hex");

  const response = await fetch(`${site}/api/payments/work`, {
    method: "POST",
    headers: { Authorization: `Bearer ${password}` },
  });
  // 404: a setting is missing on the site, or no shop has a payment account.
  if (response.status === 404) {
    console.log("Payments are off on the site: nothing done");
    return;
  }
  if (!response.ok) throw new Error(`The payments' work answered HTTP ${response.status}`);
  console.log(`Payments: ${await response.text()}`);
}

export const config = { schedule: "*/5 * * * *" };
