// Neon step 4.7 (neon-move-plan.md §8b.9 row 4.7; §7.5 row 4): every sign-in
// method of Moto Mangos, in a browser, against the app built with the
// switch on, and Moto Mangos signed in: the account page reads the user's
// own profile through the data path. No order screens (5.7 adds them).
//
// Photos: with the switch on, Moto Mangos still makes photo addresses from
// NEXT_PUBLIC_SUPABASE_URL until stage 6; the set-up points it at a closed
// loopback port, so an image there fails to load. These tests check no
// image, and a failed image request fails nothing.
import { expect, test, type Page } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { address, lastMail, lineSub, ownClientAddress, playProvider } from "./steps";

test.beforeEach(async ({ context }) => ownClientAddress(context));

async function expectAccount(page: Page, email?: string) {
  await page.goto("/account");
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();
  if (email) await expect(page.getByLabel("Email", { exact: true })).toHaveValue(email);
}

test("signed out, the account page sends the visitor to sign in", async ({ page }) => {
  await page.goto("/account");
  await expect(page).toHaveURL(/\/login\?next=%2Faccount/);
});

test("email link: asked on the form, followed from the mail, the button pressed; then the account page", async ({ page }) => {
  const email = address("link");
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByText(/Check your email for a sign-in link/)).toBeVisible();
  await page.goto((await lastMail(email)).url);
  await expect(page.getByRole("heading", { name: "Sign in to Moto Mangos" })).toBeVisible();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/auth\/confirm/);
  await expectAccount(page, email);
});

test("Google: Continue with Google, the provider faked; then the account page", async ({ page }) => {
  const email = address("google");
  const asked = await playProvider(page, "google", { sub: lineSub("g"), email, email_verified: true });
  await page.goto("/login");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page).not.toHaveURL(/\/login/);
  expect(asked).toHaveLength(1);
  expect(new URL(asked[0].searchParams.get("redirect_uri")!).pathname).toBe("/auth/api/callback/google");
  await expectAccount(page, email);
});

test("LINE: Continue with LINE sends bot_prompt=aggressive; a user with no email signs in", async ({ page }) => {
  const asked = await playProvider(page, "line", { sub: lineSub("l") });
  await page.goto("/login");
  await page.getByRole("button", { name: "Continue with LINE" }).click();
  await expect(page).not.toHaveURL(/\/login/);
  expect(asked).toHaveLength(1);
  expect(asked[0].searchParams.get("bot_prompt")).toBe("aggressive");
  expect(new URL(asked[0].searchParams.get("redirect_uri")!).pathname).toBe("/auth/api/callback/line");
  await expectAccount(page);
});

test("LINE: an ID token with a wrong signature signs nobody in", async ({ page }) => {
  await playProvider(page, "line", { sub: lineSub("bad"), wrongSignature: true });
  await page.goto("/login");
  await page.getByRole("button", { name: "Continue with LINE" }).click();
  await expect(page).toHaveURL(/\/login\?.*error=signin/);
  await expect(page.getByText("Sign-in didn't complete. Please try again.")).toBeVisible();
  await page.goto("/account");
  await expect(page).toHaveURL(/\/login/);
});

test("email sign-up is refused, and a password of an unverified address can't reach the account page", async ({ page, baseURL }) => {
  const email = address("unverified");
  const password = "correct horse battery staple 4.7";
  await page.goto("/login");
  const up = await page.request.post("/auth/api/sign-up/email", {
    headers: { origin: baseURL! },
    data: { email, password, name: "E2E Moto Mangos" },
  });
  expect(up.status()).toBe(400);
  await addPasswordUser({ email, password, name: "E2E Moto Mangos", emailVerified: false });
  const signIn = await page.request.post("/auth/api/sign-in/email", {
    headers: { origin: baseURL! },
    data: { email, password },
  });
  expect(signIn.status()).toBe(403);
  await page.goto("/account");
  await expect(page).toHaveURL(/\/login/);
});

test("rule 2: a Google-only user's verification link opened in another browser is refused, and the page says why", async ({ page, browser, baseURL }) => {
  const target = address("unverified-google");
  await playProvider(page, "google", { sub: lineSub("gv"), email: target, email_verified: true });
  await page.goto("/login");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page).not.toHaveURL(/\/login/);
  // No sign-in leaves such an address unproven: changed by hand for the rule.
  await withLocalStackDb((c) =>
    c.query(`update better_auth."user" set "emailVerified" = false where email = $1`, [target]),
  );
  const other = await browser.newContext();
  const asked = await other.request.post(`${baseURL}/auth/api/send-verification-email`, {
    headers: { origin: baseURL! },
    data: { email: target, callbackURL: "/login" },
  });
  expect(asked.status()).toBe(200);
  const link = (await lastMail(target)).url;

  const elsewhere = await other.newPage();
  await elsewhere.goto(link);
  await expect(elsewhere).toHaveURL(/\/login\?error=email-change/);
  await expect(
    elsewhere.getByText(/works only on the device signed in to the account it is for/),
  ).toBeVisible();
  await other.close();

  // On the device that is signed in: the address is verified.
  await page.goto(link);
  await expect(page).not.toHaveURL(/error=/);
  const { rows } = await withLocalStackDb((c) =>
    c.query(`select "emailVerified" as verified from better_auth."user" where email = $1`, [target]),
  );
  expect(rows).toEqual([{ verified: true }]);
});
