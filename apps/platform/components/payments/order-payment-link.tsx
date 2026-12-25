import { createClient } from "@mango/db/platform-server";
import { paymentsConfig } from "@/lib/payments/config";
import { readStaffLink } from "@/lib/payments/link-staff";
import { PaymentLinkButton } from "./payment-link-window";

/**
 * "Payment link", beside "Take payment". Nothing at all while the site has no
 * payment settings, the shop has no payment account, the order isn't booked,
 * or nothing is open and no link lives.
 */
export async function OrderPaymentLink({
  slug,
  tenant,
  orderId,
}: {
  slug: string;
  tenant: { id: string; name: string; timezone: string };
  orderId: string;
}) {
  if (!paymentsConfig()) return null;
  const read = await readStaffLink(await createClient(), tenant.id, orderId);
  if (!read.ok || !read.available || (read.open < 1 && !read.link)) return null;
  return <PaymentLinkButton slug={slug} orderId={orderId} shop={tenant.name} currency={read.currency} timeZone={tenant.timezone} />;
}
