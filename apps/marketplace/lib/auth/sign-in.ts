import { createTranslator } from "next-intl";
import { configureSignIn, type SignInMail } from "@mango/db/auth/setup";
import { isLocale, localeCookie, type Locale } from "@/i18n/config";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import { isAdminEmail, parseAdminEmails } from "./admin-emails";

/**
 * Moto Mangos' sign-in brand for its own Better Auth instance
 * (neon-move-plan.md §8b.9 row 4.4; C4 item 2): its name, cookie prefix,
 * sender and the two emails, in English or Thai (the language cookie, else
 * the browser's). Registered once here; instrumentation.ts, proxy.ts and the
 * Better Auth route import this. Nothing is built or sent while the switch
 * (NEXT_PUBLIC_MW_SIGN_IN) is off. It holds no secret (the proxy imports it
 * too).
 *
 * The address is not here: the instance reads MW_SITE_URL (required, an
 * http or https origin) when it is built, with the switch on. The sender:
 * EMAIL_FROM.
 *
 * The admin role sync (C4 item 4, L5): at every session create, the
 * instance's after-hook asks isListed() (ADMIN_EMAILS, read at that moment,
 * through the same isAdminEmail() as requireAdmin()) and hands the answer to
 * platform_private.sync_admin_role(), which also needs Better Auth's own
 * verified flag to grant (packages/db, role-sync.ts).
 */

const messages = { en, th } as const;

function localeOf(request: Request | undefined): Locale {
  const cookie = request?.headers
    .get("cookie")
    ?.split(";")
    .map((c) => c.trim().split("="))
    .find(([name]) => name === localeCookie)?.[1];
  if (isLocale(cookie)) return cookie;
  const accepted = request?.headers.get("accept-language") ?? "";
  return /^\s*th\b/i.test(accepted) ? "th" : "en";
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

export const motoMangosSignIn = {
  appName: "Moto Mangos",
  cookiePrefix: "moto-mangos",
  from: process.env.EMAIL_FROM?.trim() || "Moto Mangos <sign-in@example.invalid>",
  emails: {
    verifyAddress: ({ url, request }: { url: string; request?: Request }) =>
      email("verifyAddress", url, request),
    signInLink: ({ url, request }: { url: string; request?: Request }) =>
      email("signInLink", url, request),
  },
  adminRoleSync: {
    isListed: (address: string | null) =>
      isAdminEmail(address, parseAdminEmails(process.env.ADMIN_EMAILS)),
  },
};

configureSignIn(motoMangosSignIn);
