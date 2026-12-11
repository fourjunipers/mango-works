import { createTranslator } from "next-intl";
import { configureSignIn, type SignInMail } from "@mango/db/auth/setup";
import { localeCookie, pickLocale, type Locale } from "@/i18n/config";
import en from "@/messages/en.json";
import th from "@/messages/th.json";

/**
 * The platform's sign-in brand for its own Better Auth instance
 * (neon-move-plan.md §8b.9 row 4.3; C4 item 2): its name, address, cookie
 * prefix, sender and the two emails, in the reader's language (the language
 * cookie, else the browser's, as the app's pages pick it). Registered once
 * here; instrumentation.ts, proxy.ts and the Better Auth route import this.
 * Nothing is built or sent while the switch (NEXT_PUBLIC_MW_SIGN_IN) is off.
 * It holds no secret (the proxy imports it too).
 *
 * The address: MW_SITE_URL if set; else, on Netlify, the site's main address
 * in production (URL) and the deploy's own elsewhere (DEPLOY_PRIME_URL);
 * else the local dev server. The sender: EMAIL_FROM (the outbox's neutral
 * Mango Works address, decision 16).
 */

const messages = { en, th } as const;

function siteAddress(env: NodeJS.ProcessEnv = process.env): string {
  const address =
    env.MW_SITE_URL ||
    (env.CONTEXT === "production" ? env.URL : env.DEPLOY_PRIME_URL) ||
    "http://localhost:3200";
  return new URL(address).origin;
}

function localeOf(request: Request | undefined): Locale {
  const cookie = request?.headers
    .get("cookie")
    ?.split(";")
    .map((c) => c.trim().split("="))
    .find(([name]) => name === localeCookie)?.[1];
  return pickLocale(cookie, request?.headers.get("accept-language"));
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function email(
  kind: "verifyAddress" | "signInLink",
  url: string,
  request: Request | undefined,
): SignInMail {
  const locale = localeOf(request);
  const t = createTranslator({
    locale,
    messages: messages[locale],
    namespace: `SignInEmail.${kind}`,
  });
  const lines = [t("intro"), t("ignore")];
  return {
    subject: t("subject"),
    text: [lines[0], url, lines[1]].join("\n\n"),
    html: [
      `<p>${escapeHtml(lines[0])}</p>`,
      `<p><a href="${escapeHtml(url)}">${escapeHtml(t("button"))}</a></p>`,
      `<p>${escapeHtml(lines[1])}</p>`,
    ].join("\n"),
  };
}

export const platformSignIn = {
  appName: "Mango Works",
  baseURL: siteAddress(),
  cookiePrefix: "mw-platform",
  from: process.env.EMAIL_FROM?.trim() || "Mango Works <sign-in@example.invalid>",
  emails: {
    verifyAddress: ({ url, request }: { url: string; request?: Request }) =>
      email("verifyAddress", url, request),
    signInLink: ({ url, request }: { url: string; request?: Request }) =>
      email("signInLink", url, request),
  },
};

configureSignIn(platformSignIn);
