import { createClient } from "@mango/db/platform-server";
import { paymentsConfig } from "@/lib/payments/config";
import { readOrderPayments } from "@/lib/payments/order";
import { shownPages } from "@/lib/payments/shown";
import { PaymentLines } from "./payment-lines";

/**
 * How the order's online payments stand, with "Check now", and what a person
 * must look at. It needs the shop and the order's id and nothing of the page
 * around it, so another order page can take it over as it is. Nothing at all
 * while the site has no payment settings or the order has no payment page.
 */
export async function OrderPayments({
  slug,
  tenant,
  orderId,
}: {
  slug: string;
  tenant: { id: string; timezone: string };
  orderId: string;
}) {
  if (!paymentsConfig()) return null;
  const read = await readOrderPayments(await createClient(), tenant.id, orderId);
  if (read === "not_allowed") return null;
  if (read && read.pages.length === 0 && read.red_lines.length === 0 && !read.ask_manager) return null;
  return (
    <PaymentLines
      slug={slug}
      orderId={orderId}
      timeZone={tenant.timezone}
      pages={read ? shownPages(read.pages, new Date().getTime()) : null}
      redLines={read?.red_lines ?? []}
      askManager={read?.ask_manager}
      canceled={read?.order_status === "canceled"}
    />
  );
}
