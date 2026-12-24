/**
 * The email sign-in link and signing out, end to end (Neon move stage 3:
 * the sign-in helper). Password sign-in is in foundations.spec.ts; Google
 * and LINE can't be driven here and are held by the helper's unit tests
 * (packages/db/src/auth/browser.test.ts). Needs local Supabase and its
 * Mailpit inbox, with the demo seed.
 */
import { expect, test, type Page } from "@playwright/test";
import { demo } from "./helpers";

test.skip(!!process.env.PLAYWRIGHT_BASE_URL, "needs local Supabase");

/** Local Supabase test inbox; MAILPIT_URL when the stack runs on other ports. */
const MAILPIT = process.env.MAILPIT_URL ?? "http://127.0.0.1:54324/api/v1";

// One address per test and project: a second link asked for the same
// address voids the first, and tests run in parallel. Each is a BSR member
// (any member may open /bsr/me).
const emails = {
  link: { phone: demo.bsrManager, desktop: demo.bsrMechanic },
  signOut: { phone: demo.bsrDriver, desktop: demo.bsrStaff },
  noScripts: { phone: demo.both, desktop: demo.bsrOwner },
};
const emailFor = (use: keyof typeof emails, project: string) =>
  emails[use][project === "phone" ? "phone" : "desktop"];

async function clearInbox(email: string) {
  await fetch(`${MAILPIT}/search?query=${encodeURIComponent(`to:${email}`)}`, {
    method: "DELETE",
  });
}

async function signInLink(email: string): Promise<string> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const search = await fetch(
      `${MAILPIT}/search?query=${encodeURIComponent(`to:${email}`)}`,
    ).then((r) => r.json());
    const id = search.messages?.[0]?.ID;
    if (id) {
      const message = await fetch(`${MAILPIT}/message/${id}`).then((r) =>
        r.json(),
      );
      const href = /href="([^"]+)"/.exec(message.HTML)?.[1];
      if (href) return href.replace(/&amp;/g, "&");
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`No sign-in email arrived for ${email}`);
}

async function askForLink(page: Page, email: string, next: string) {
  await clearInbox(email);
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page
    .getByRole("button", { name: "Email me a sign-in link instead" })
    .click();
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Check your email" }),
  ).toBeVisible({ timeout: 15_000 });
  return signInLink(email);
}

/** The page an emailed link opens: its one button signs in. */
const pressSignIn = (page: Page) =>
  page.getByRole("button", { name: "Sign in", exact: true }).click();

test("an email link signs in and lands on next; used again, it is refused", async ({
  page,
}, info) => {
  const email = emailFor("link", info.project.name);
  const link = await askForLink(page, email, "/bsr/me");
  expect(link).toContain("/auth/confirm?next=%2Fbsr%2Fme");
  expect(link).toContain("token_hash=");

  // Opened three times, nothing happens; then the button.
  for (let i = 0; i < 3; i++) await page.goto(link);
  await expect(page.getByText("Press the button to finish signing in.")).toBeVisible();
  expect(await page.context().cookies()).not.toContainEqual(
    expect.objectContaining({ name: expect.stringContaining("auth-token") }),
  );
  await pressSignIn(page);
  await expect(page).toHaveURL(/\/bsr\/me$/);

  await page.context().clearCookies();
  await page.goto(link);
  await pressSignIn(page);
  await expect(page).toHaveURL(/\/login\?error=link&next=%2Fbsr%2Fme$/);
  await expect(page.getByRole("alert").first()).toHaveText(
    "That link has expired or was already used. Ask for a new one.",
  );
});

test("an email link signs in with scripts switched off", async ({
  page,
  browser,
}, info) => {
  const link = await askForLink(page, emailFor("noScripts", info.project.name), "/bsr/me");
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    const plain = await context.newPage();
    await plain.goto(link);
    await pressSignIn(plain);
    await expect(plain).toHaveURL(/\/bsr\/me$/);
  } finally {
    await context.close();
  }
});

test("signing out ends the session", async ({ page }, info) => {
  const email = emailFor("signOut", info.project.name);
  await page.goto(await askForLink(page, email, "/bsr/me"));
  await pressSignIn(page);
  await expect(page).toHaveURL(/\/bsr\/me$/);

  await page
    .getByRole("main")
    .getByRole("button", { name: "Sign out" })
    .click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/bsr/me");
  await expect(page).toHaveURL(/\/login\?next=%2Fbsr%2Fme$/);
});

test("a link of a type the app doesn't send is refused", async ({ page }) => {
  await page.goto("/auth/confirm?token_hash=abc&type=recovery&next=%2Fbsr");
  await pressSignIn(page);
  await expect(page).toHaveURL(/\/login\?error=link&next=%2Fbsr$/);
});
