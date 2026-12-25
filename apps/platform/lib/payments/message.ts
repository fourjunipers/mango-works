import "server-only";
import { PaymentsSetupError, type PaymentAccount } from "@mango/payments";
import { DoorError } from "./doors";
import type { Engine } from "./engine";
import { again, lookAtPage } from "./look";
import { isNotUnderstood } from "./not-understood";

/**
 * A MESSAGE FROM A PROVIDER is a knock on the door: is it genuine, and which
 * page is it about? What it says is never read. Then the page is looked at as
 * for everybody else.
 *
 * A stranger's message ends at the first question, before the database or the
 * provider is asked anything, and every such end looks the same: "nothing
 * here", as if this address didn't exist.
 */
export type Heard =
  | "nothing_here"
  /** Looked at, or nothing to us. */
  | "done"
  /** Not now: the provider sends it again, and the timer asks too. */
  | "later";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function accountIn(provider: string, account: string): PaymentAccount | null {
  if (provider !== "pretend" && provider !== "stripe") return null;
  return /^[A-Za-z0-9_:.-]{1,200}$/.test(account) ? { provider, account } : null;
}

export async function hearMessage(
  engine: Engine,
  account: PaymentAccount,
  body: string,
  headers: Headers,
): Promise<Heard> {
  let about: string | null;
  try {
    const message = await engine.paymentsFor(account).readMessage(body, headers);
    if (!message.ok) {
      // Genuine, but the provider had to be asked whose it is and didn't answer.
      if (message.code === "no_answer" || message.code === "busy") return "later";
      if (!isNotUnderstood(message.code)) return "nothing_here";
      // Genuine, and which page can't be read: sent again it reads the same.
      // The timer finds what it was about.
      engine.report({ what: "not_understood", detail: "message" });
      return "done";
    }
    about = message.about;
  } catch (error) {
    if (error instanceof PaymentsSetupError) return "nothing_here";
    throw error;
  }
  if (about === null) return "done";
  // From here on it is genuine. Whatever breaks on our side, the database above
  // all, the provider is told to send it again.
  try {
    return await lookByRef(engine, account, about);
  } catch (error) {
    if (!(error instanceof DoorError)) engine.report({ what: "message_failed" });
    else if (error.code !== "try_again") engine.report({ what: "books_refused", detail: error.detail });
    return "later";
  }
}

/**
 * A page known only by its number at the provider: our own row's id is the
 * reference the provider kept for us. Without one, or with one that isn't a
 * row of ours, the payment belongs to other software and is left alone.
 */
export async function lookByRef(engine: Engine, account: PaymentAccount, ref: string): Promise<"done" | "later"> {
  const answer = await engine.paymentsFor(account).standing(ref);
  if (!answer.ok) {
    if (answer.code === "not_ours" || answer.code === "not_found") return "done";
    if (isNotUnderstood(answer.code)) {
      // Whose it is can't be read either: only a page we know by this number is ours.
      const told = await again(() => engine.doors.notUnderstood({ account, ref }));
      if (told.ok && told.first) engine.report({ what: "not_understood", detail: "message" });
      return "done";
    }
    if (answer.code !== "no_answer" && answer.code !== "busy")
      engine.report({ what: "provider_refused", detail: answer.code });
    return "later";
  }
  const { reference } = answer.standing;
  if (!UUID.test(reference)) return "done";
  const looked = await lookAtPage(engine, reference, { ref, via: account });
  return looked.ok || looked.reason === "not_found" || looked.reason === "not_understood" ? "done" : "later";
}

/** The body as text, or null when it is longer than any real message. */
export async function shortBody(request: Request, most = 256 * 1024): Promise<string | null> {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(parts).toString("utf8");
    size += value.byteLength;
    if (size > most) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
}
