import { answer, notHere, sameText } from "@/lib/files/requests";
import { timerPassword } from "@/lib/payments/config";
import { paymentEngine } from "@/lib/payments/engine";
import { runPaymentWork } from "@/lib/payments/work";

/**
 * The payment timer's work, every five minutes. Called by
 * netlify/functions/payments-work.mts with the timer's password, which both
 * sides derive from PAYMENTS_DB_SECRET. While payments are off, or no shop
 * has a payment account: 404. The answer is counts only.
 */
export async function POST(request: Request) {
  const engine = paymentEngine();
  if (!engine) return notHere();
  const given = request.headers.get("authorization") ?? "";
  if (!sameText(given, `Bearer ${timerPassword(engine.config)}`)) return new Response(null, { status: 401 });
  const report = await runPaymentWork(engine);
  if (report.accounts === 0 && !report.stopped) return notHere();
  return answer(report);
}
