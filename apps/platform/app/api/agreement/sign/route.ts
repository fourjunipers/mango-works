import { createClient } from "@mango/db/platform-server";
import { answerOf, letterRefusal, MOST_BYTES, notKnown, readSignRequest, refusal, type DbAnswer } from "@/lib/agreement/sign";
import { copyAgreementSoon } from "@/lib/files/agreement-copy-soon";
import { siteOrigin } from "@/lib/qr";
import { getMemberships, getUser } from "@/lib/session";

/**
 * POST /api/agreement/sign: the customer's Sign, on the shop's own device, as
 * the staff member who is signed in there.
 *
 * A route and not a server action, so that a page that is signed out gets an
 * answer in JSON and keeps what was typed: the proxy lets exactly this
 * address through (proxy.ts). So everything is checked here, in this order,
 * and the body is not read before the first three: our own page asks, a
 * person is signed in, the size. Who may give an agreement is the database's
 * to say.
 *
 * No word that was typed is ever logged.
 */
const say = ({ status, body }: { status: number; body: unknown }) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

async function sign(request: Request) {
  const site = await siteOrigin();
  if (site === null || request.headers.get("origin") !== site) return refusal(403, "wrong_address");
  if (!(await getUser())) return refusal(401, "signed_out");
  const length = request.headers.get("content-length") ?? "";
  if (!/^[1-9]\d*$/.test(length)) return refusal(400, "bad_input");
  if (Number(length) > MOST_BYTES) return refusal(413, "too_big");

  if (!/^application\/json\s*(;|$)/i.test(request.headers.get("content-type") ?? "")) return refusal(400, "bad_input");
  const read = readSignRequest(await request.text());
  if (!read) return refusal(400, "bad_input");
  const membership = (await getMemberships()).find((m) => m.tenant.slug === read.shop);
  if (!membership) return refusal(403, "not_allowed");
  const letters = letterRefusal(read.request.details);
  if (letters) return letters;

  // Not in the generated types' words: the database checks the shape again.
  const db = (await createClient()) as unknown as {
    rpc(fn: "sign_agreement", args: { p_tenant_id: string; p_request: unknown }): PromiseLike<DbAnswer>;
  };
  const answer = await db.rpc("sign_agreement", { p_tenant_id: membership.tenant.id, p_request: read.request });
  const sent = answerOf(answer);
  if (sent === notKnown) console.error("agreement sign: not known", answer.error?.code ?? "no code");
  // Into the shop's own Drive, after this answer has gone out.
  const signed = answer.data as { ok?: unknown; id?: unknown } | null;
  if (signed?.ok === true && typeof signed.id === "string") copyAgreementSoon(membership.tenant.id, signed.id);
  return sent;
}

export async function POST(request: Request): Promise<Response> {
  try {
    return say(await sign(request));
  } catch {
    // The connection to the database may have gone after it wrote.
    console.error("agreement sign: no answer");
    return say(notKnown);
  }
}
