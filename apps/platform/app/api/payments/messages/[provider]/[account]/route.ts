import { answer, notHere } from "@/lib/files/requests";
import { paymentEngine } from "@/lib/payments/engine";
import { accountIn, hearMessage, shortBody } from "@/lib/payments/message";

/**
 * The address for a provider's messages, one for each account:
 * /api/payments/messages/<provider>/<account>. Everything that isn't a
 * genuine message of that account's gets the same 404 as an address that
 * doesn't exist, and so does everything while payments are off.
 */
export async function POST(
  request: Request,
  { params }: RouteContext<"/api/payments/messages/[provider]/[account]">,
) {
  const engine = paymentEngine();
  if (!engine) return notHere();
  const { provider, account: name } = await params;
  const account = accountIn(provider, name);
  if (!account) return notHere();
  const body = await shortBody(request);
  if (!body) return notHere();
  const heard = await hearMessage(engine, account, body, request.headers);
  if (heard === "nothing_here") return notHere();
  return heard === "done" ? answer({ ok: true }) : answer({ ok: false }, 503);
}
