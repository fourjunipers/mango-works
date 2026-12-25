// Neon step 4.7 (neon-move-plan.md §8b.9 row 4.7; §7.5 row 4): every sign-in
// method of the platform, in a browser, against the app built with the
// switch on. No order screens (5.7 adds them). A new user belongs to no
// shop, so signed in means the "You're not in a shop yet" screen, which
// names the user's email.
import { expect, test } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { address, lastMail, lineSub, ownClientAddress, playProvider } from "./steps";

test.beforeEach(async ({ context }) => ownClientAddress(context));

const PASSWORD = "correct horse battery staple 4.7";
async function expectSignedIn(page: import("@playwright/test").Page, email?: string) {
  await expect(page.getByText("You're not in a shop yet")).toBeVisible();
  if (email) await expect(page.getByText(email)).toBeVisible();
}

test("email and password: refused for an unverified address, signed in for a verified one; email sign-up is refused", async ({ page, baseURL }) => {
  const email = address("password");
  await page.goto("/login");
  const up = await page.request.post("/auth/api/sign-up/email", {
    headers: { origin: baseURL! },
    data: { email, password: PASSWORD, name: "E2E Platform" },
  });
  expect(up.status()).toBe(400);

  // An address not verified: the form refuses, and no signed-in page.
  await addPasswordUser({ email, password: PASSWORD, name: "E2E Platform", emailVerified: false });
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.goto("/");
  await expect(page).toHaveURL(/\/login/);

  const verified = address("password-verified");
  await addPasswordUser({ email: verified, password: PASSWORD, name: "E2E Platform" });
  await page.goto("/login");
  await page.getByLabel("Email").fill(verified);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expectSignedIn(page, verified);
});

test("email link: asked on the form, followed from the mail, the button pressed", async ({ page }) => {
  const email = address("link");
  await page.goto("/login");
  await page.getByRole("button", { name: "Email me a sign-in link instead" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(page.getByText(/Check your email for a sign-in link/)).toBeVisible();
  await page.goto((await lastMail(email)).url);
  await expect(page.getByRole("heading", { name: "Sign in to Mango Works" })).toBeVisible();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expectSignedIn(page, email);
});

test("Google: Continue with Google, the provider faked", async ({ page }) => {
  const email = address("google");
  const asked = await playProvider(page, "google", { sub: lineSub("g"), email, email_verified: true });
  await page.goto("/login");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expectSignedIn(page, email);
  expect(asked).toHaveLength(1);
  expect(new URL(asked[0].searchParams.get("redirect_uri")!).pathname).toBe("/auth/api/callback/google");
});

test("LINE: Continue with LINE, a user with no email; no bot_prompt on the platform", async ({ page }) => {
  const asked = await playProvider(page, "line", { sub: lineSub("l") });
  await page.goto("/login");
  await page.getByRole("button", { name: "Continue with LINE" }).click();
  await expectSignedIn(page);
  expect(asked).toHaveLength(1);
  expect(new URL(asked[0].searchParams.get("redirect_uri")!).pathname).toBe("/auth/api/callback/line");
  expect(asked[0].searchParams.get("bot_prompt")).toBeNull();
});

test("LINE: an ID token with a wrong signature signs nobody in", async ({ page }) => {
  await playProvider(page, "line", { sub: lineSub("bad"), wrongSignature: true });
  await page.goto("/login");
  await page.getByRole("button", { name: "Continue with LINE" }).click();
  await expect(page).toHaveURL(/\/login\?.*error=signin/);
  await expect(page.getByText("Sign-in didn't finish. Please try again.")).toBeVisible();
  await page.goto("/");
  await expect(page).toHaveURL(/\/login/);
});

test("rule 2: a Google-only user's verification link opened in another browser is refused, and the page says why", async ({ page, browser, baseURL }) => {
  const target = address("unverified-google");
  await playProvider(page, "google", { sub: lineSub("gv"), email: target, email_verified: true });
  await page.goto("/login");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expectSignedIn(page);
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

