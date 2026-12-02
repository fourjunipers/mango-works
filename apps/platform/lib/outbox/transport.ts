/**
 * Transports: Resend in production (Phase 6 turns it on, with a verified
 * domain: decision 16), and a fake that behaves as Resend does, for tests.
 * No key is kept in the repo: the Resend transport takes it from the
 * environment of whoever builds it.
 */
import type { Email, EmailTransport, SendLimits } from "./types";

/**
 * Sends through Resend's HTTP API, with the message's idempotency key (a
 * repeat within 24 hours is answered with the first result and not sent
 * again) and a timeout (the request is aborted).
 */
export function resendTransport(apiKey: string): EmailTransport {
  if (!apiKey) throw new Error("A Resend API key is needed");
  return {
    async send(email: Email, limits: SendLimits) {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": email.idempotencyKey,
        },
        body: JSON.stringify({
          from: email.from,
          to: email.to,
          ...(email.replyTo ? { reply_to: email.replyTo } : {}),
          subject: email.subject,
          text: email.text,
          html: email.html,
        }),
        signal: AbortSignal.timeout(limits.timeoutMs),
      });
      if (!response.ok)
        throw new Error(`Resend answered HTTP ${response.status}`);
      const body = (await response.json()) as { id?: string };
      return { id: body.id ?? "" };
    },
  };
}

/** A clock a test moves by hand (milliseconds). */
export class FakeClock {
  constructor(public ms = 0) {}
  readonly now = () => this.ms;
  advance(ms: number) {
    this.ms += ms;
  }
}

/**
 * The provider, faked as Resend behaves:
 *  - an idempotency key it has accepted before is answered with the first
 *    result, and nothing is sent again (`sent` holds each email once;
 *    `repeats` counts the answered repeats);
 *  - `failures` makes the next n sends fail before anything is accepted;
 *  - `latencyMs` is how long a send takes on `clock`; a send that takes
 *    longer than its timeout is aborted by the caller, but, as with a real
 *    provider, it may have been accepted: here it always is (the worst case).
 *  - `beforeSend` runs inside a send, before it is accepted (to start another
 *    run meanwhile).
 */
export class FakeTransport implements EmailTransport {
  readonly sent: Email[] = [];
  readonly timeouts: number[] = [];
  private readonly accepted = new Map<string, string>();
  attempts = 0;
  repeats = 0;
  failures = 0;
  latencyMs = 0;
  beforeSend?: (email: Email, call: number) => Promise<void>;

  constructor(readonly clock?: FakeClock) {}

  async send(email: Email, limits: SendLimits) {
    const call = ++this.attempts;
    this.timeouts.push(limits.timeoutMs);
    if (this.failures > 0) {
      this.failures--;
      throw new Error("fake transport: provider unavailable");
    }
    await this.beforeSend?.(email, call);
    const known = this.accepted.get(email.idempotencyKey);
    const id = known ?? `fake-${this.sent.length + 1}`;
    if (known) this.repeats++;
    else {
      this.accepted.set(email.idempotencyKey, id);
      this.sent.push(email);
    }
    if (this.latencyMs > limits.timeoutMs) {
      this.clock?.advance(limits.timeoutMs);
      throw new Error("fake transport: timed out (the provider may have it)");
    }
    this.clock?.advance(this.latencyMs);
    return { id };
  }
}
