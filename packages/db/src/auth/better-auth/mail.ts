/**
 * Sign-in emails (verify an address, a sign-in link): through Resend, with
 * the app's brand, or into a capturing transport that sends nothing.
 *
 *   MW_SIGN_IN_EMAIL   "resend" or "capture". Unset: "resend" when
 *                      NODE_ENV is production, else "capture".
 *   RESEND_API_KEY     needed for "resend" (the platform's own variable).
 *
 * "capture" keeps each email in memory (capturedMail(), for tests) and, in
 * development only, prints the link it carries to the server's console so a
 * developer can follow it. It never calls anyone.
 */
import { isPlaceholderEmail } from "./placeholder";

/** One email, as the app's brand writes it. */
export type SignInMail = {
  subject: string;
  text: string;
  html: string;
};

export type OutgoingMail = SignInMail & { from: string; to: string };

/** `url` is the link the email carries (kept by the capturing transport). */
export type MailTransport = {
  send(mail: OutgoingMail, url: string): Promise<void>;
};

/**
 * A transport that refuses (throws) any mail to a placeholder address, one
 * under the reserved .invalid domain (placeholder.ts; step 4.5, Fable's note
 * B): the instance sends every sign-in mail through it, so none is ever sent
 * to one, whatever route asked.
 */
export function refusePlaceholderRecipients(transport: MailTransport): MailTransport {
  return {
    async send(mail, url) {
      if (isPlaceholderEmail(mail.to))
        throw new Error("Sign-in mail refused: the recipient is a placeholder address");
      await transport.send(mail, url);
    },
  };
}

type Captured = OutgoingMail & { url: string };

const store = globalThis as typeof globalThis & {
  __mwSignInMail?: Captured[];
};

/** Emails the capturing transport has kept, oldest first. */
export function capturedMail(): readonly Captured[] {
  return (store.__mwSignInMail ??= []);
}

export function clearCapturedMail(): void {
  store.__mwSignInMail = [];
}

export function captureTransport(): MailTransport {
  return {
    async send(mail, url) {
      (store.__mwSignInMail ??= []).push({ ...mail, url });
      if (process.env.NODE_ENV === "development")
        console.info(`[sign-in email to ${mail.to}] ${url}`);
    },
  };
}

export function resendTransport(apiKey: string): MailTransport {
  return {
    async send(mail) {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: mail.from,
          to: mail.to,
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok)
        throw new Error(`Resend answered HTTP ${response.status}`);
    },
  };
}

export type MailChoice = {
  kind: "resend" | "capture";
  transport: MailTransport;
};

/** The transport this environment uses. Refuses "resend" with no key. */
export function chooseTransport(
  env: NodeJS.ProcessEnv = process.env,
): MailChoice {
  const kind =
    env.MW_SIGN_IN_EMAIL ||
    (env.NODE_ENV === "production" ? "resend" : "capture");
  if (kind === "capture")
    return { kind: "capture", transport: captureTransport() };
  if (kind !== "resend")
    throw new Error('MW_SIGN_IN_EMAIL must be "resend" or "capture"');
  const key = env.RESEND_API_KEY;
  if (!key)
    throw new Error("Sign-in emails need RESEND_API_KEY (or MW_SIGN_IN_EMAIL=capture)");
  return { kind: "resend", transport: resendTransport(key) };
}
