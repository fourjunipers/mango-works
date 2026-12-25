import { linkAnswerOf, readLinkRequest } from "@/lib/agreement/link";
import { agreementLinkConfig, keptLink, linkMark, signByLink } from "@/lib/agreement/link-data";
import { letterRefusal, MOST_BYTES, notKnown, refusal, type Answer } from "@/lib/agreement/sign";

/**
 * POST /agreement/sign: the customer's Sign on his own phone, by the link in
 * the cookie. Nobody is signed in here. Checked in this order, and the body
 * is not read before the first four: the setting, our own page asks, the
 * link, the size. Whether the link is good, and all of what was typed, is the
 * database's to say (public.sign_agreement_link()).
 *
 * No word that was typed is ever logged, and no secret.
 */
const say = ({ status, body }: Answer) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

async function sign(request: Request): Promise<Answer> {
  const config = agreementLinkConfig();
  if (!config) return refusal(404, "not_found");
  if (request.headers.get("origin") !== config.siteUrl) return refusal(403, "wrong_address");
  const secret = await keptLink();
  if (!secret) return refusal(401, "signed_out");
  const length = request.headers.get("content-length") ?? "";
  if (!/^[1-9]\d*$/.test(length)) return refusal(400, "bad_input");
  if (Number(length) > MOST_BYTES) return refusal(413, "too_big");

  if (!/^application\/json\s*(;|$)/i.test(request.headers.get("content-type") ?? "")) return refusal(400, "bad_input");
  const read = readLinkRequest(await request.text());
  if (!read) return refusal(400, "bad_input");
  // Another link was opened in this browser since: this page's words belong to the first.
  if (read.link !== linkMark(secret)) return refusal(401, "signed_out");
  const letters = letterRefusal(read.request.details);
  if (letters) return letters;

  const answer = await signByLink(secret, read.request);
  if (answer.error) console.error("agreement link sign: refused", answer.error.code ?? "no code");
  return linkAnswerOf(answer);
}

export async function POST(request: Request): Promise<Response> {
  try {
    return say(await sign(request));
  } catch {
    // The connection to the database may have gone after it wrote.
    console.error("agreement link sign: no answer");
    return say(notKnown);
  }
}
