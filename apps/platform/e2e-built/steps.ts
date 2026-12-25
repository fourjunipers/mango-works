// Neon step 4.7: steps for sign-in against the built app (playwright.built.config.ts).
// The app's kept sign-in mail, and the provider's part of a Google or LINE
// sign-in: the browser's trip to Google or LINE is caught here and sent
// straight back to the app's callback with a code carrying the ID token's
// claims, which the fake token endpoint inside the built app (loaded by
// the harness only, packages/db/testing) answers. Nothing reaches Google
// or LINE.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";

type Mail = { to: string; subject: string; url: string };

const APP = "platform";

const mailFile = () =>
  join(process.env.MW_BUILT_APP_MAIL_DIR ?? "", `${APP}.jsonl`);

/** The last mail the built app kept for `to`, waiting up to 10 s for it. */
export async function lastMail(to: string): Promise<Mail> {
  const until = Date.now() + 10_000;
  for (;;) {
    const file = mailFile();
    const mail = existsSync(file)
      ? readFileSync(file, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Mail)
          .filter((m) => m.to === to)
          .at(-1)
      : undefined;
    if (mail) return mail;
    if (Date.now() > until) throw new Error(`no mail to ${to}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

const PROVIDERS = {
  google: "https://accounts.google.com/**",
  line: "https://access.line.me/**",
} as const;

/** The code the built app's fake token endpoint reads its claims from. */
const fakeCode = (claims: Record<string, unknown>) =>
  `${["mw", "fake."].join("")}${Buffer.from(JSON.stringify(claims)).toString("base64url")}`;

/**
 * Plays the provider for the page's next Google or LINE sign-in: answers
 * the browser's request for the provider's authorize page with a redirect
 * back to the app's callback, the code carrying `claims` (and the nonce the
 * app sent). Returns the authorize addresses the app sent the browser to.
 */
export async function playProvider(
  page: Page,
  provider: keyof typeof PROVIDERS,
  claims: Record<string, unknown>,
) {
  const asked: URL[] = [];
  await page.route(PROVIDERS[provider], async (route) => {
    const authorize = new URL(route.request().url());
    asked.push(authorize);
    const nonce = authorize.searchParams.get("nonce");
    const back = new URL(authorize.searchParams.get("redirect_uri")!);
    back.searchParams.set("code", fakeCode({ ...claims, ...(nonce ? { nonce } : {}) }));
    back.searchParams.set("state", authorize.searchParams.get("state") ?? "");
    await route.fulfill({ status: 302, headers: { location: back.toString() } });
  });
  return asked;
}

/** A unique address for this run. */
export const address = (what: string) =>
  `e2e-${APP}-${what}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@example.test`;
/** A LINE user id for this run (U + letters and digits, as LINE's are). */
export const lineSub = (what: string) =>
  `U${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}${what}`;

/**
 * Gives the browser its own client address for one test. Better Auth's
 * rate limit (3 sign-ins per path in 10 s per client, in a production
 * build) and our own (packages/db, tries.ts) count by the header Netlify
 * sets; these tests sign in faster than that from one machine.
 */
export async function ownClientAddress(context: BrowserContext) {
  const n = () => 1 + Math.floor(Math.random() * 250);
  await context.setExtraHTTPHeaders({ "x-nf-client-connection-ip": `10.${n()}.${n()}.${n()}` });
}

/**
 * Forgets the sign-in tries counted so far on the test's own stack. One made-up
 * person signs in for every test of a file here, which is more than an email
 * may in 15 minutes (platform_private.take_sign_in_try()).
 */
export const forgetTries = () =>
  withLocalStackDb((c) => c.query("delete from platform_private.tries"));

/**
 * Plays the person who presses Cancel at Google or LINE: the provider sends
 * the browser back with an error and no code. Returns a way to stop, which
 * also holds the authorize addresses the app sent the browser to.
 */
export async function refuseProvider(page: Page, provider: keyof typeof PROVIDERS) {
  const asked: URL[] = [];
  const refuse = async (route: import("@playwright/test").Route) => {
    const authorize = new URL(route.request().url());
    asked.push(authorize);
    const back = new URL(authorize.searchParams.get("redirect_uri")!);
    back.searchParams.set("error", "access_denied");
    back.searchParams.set("state", authorize.searchParams.get("state") ?? "");
    await route.fulfill({ status: 302, headers: { location: back.toString() } });
  };
  await page.route(PROVIDERS[provider], refuse);
  return Object.assign(() => page.unroute(PROVIDERS[provider], refuse), { asked });
}
