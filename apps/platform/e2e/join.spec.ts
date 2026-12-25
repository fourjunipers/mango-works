/**
 * The invitation page (/join) on Supabase: what only Supabase can show. The
 * emailed sign-in link comes back to the invitation, and "Use another
 * account" ends this device's session alone. Every other case, and that the
 * token is nowhere it should not be, is in e2e-built/join.spec.ts.
 *
 * The token is a secret, in a test's output too: none in an expect(), no
 * trace, and openLink() drops Playwright's own words, which quote the address.
 */
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { exactlyOne } from "@mango/db/rows";
import { demo, demoPassword } from "./helpers";
import { ownerClient, sessionAlive } from "./shop-settings";

test.skip(!!process.env.PLAYWRIGHT_BASE_URL, "needs local Supabase");
test.use({ trace: "off" });

const MAILPIT = process.env.MAILPIT_URL ?? "http://127.0.0.1:54324/api/v1";
const SHOP = "big-fleet";

/** A link to the big demo shop, as its owner makes it. */
async function makeLink(role: string) {
  const { db, tenantId } = await ownerClient(demo.bigOwner, SHOP);
  const { data, error } = await db.rpc("create_team_invitation", {
    p_tenant_id: tenantId,
    p_role: role,
  });
  const made = data as { ok?: boolean; token?: string } | null;
  if (error || !made?.ok || !made.token) throw new Error("no link was made");
  return { db, tenantId, token: made.token };
}

async function openLink(page: Page, token: string) {
  const failed = await page
    .goto(`/join?openExternalBrowser=1#${token}`)
    .then(() => false, () => true);
  if (failed) throw new Error("the link's page did not open");
}

async function mailedLink(email: string): Promise<string> {
  for (let attempt = 0; attempt < 60; attempt++) {
    const found = await fetch(
      `${MAILPIT}/search?query=${encodeURIComponent(`to:${email}`)}`,
    ).then((r) => r.json());
    const id = found.messages?.[0]?.ID;
    if (id) {
      const mail = await fetch(`${MAILPIT}/message/${id}`).then((r) => r.json());
      const href = /href="([^"]+)"/.exec(mail.HTML)?.[1];
      if (href) return href.replace(/&amp;/g, "&");
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("no sign-in email arrived");
}

test("someone new: an emailed sign-in link comes back to the invitation, and Join opens the shop", async ({
  page,
}, info) => {
  // Each width its own role, so the clean-up below never meets the other's person.
  const role = info.project.name.startsWith("phone") ? "driver" : "mechanic";
  const { db, tenantId, token } = await makeLink(role);
  const email = `join-${info.project.name}-${randomUUID().slice(0, 8)}@example.test`;
  await openLink(page, token);
  await page
    .getByRole("button", { name: "Email me a sign-in link instead" })
    .click();
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(page.getByText("Check your email for a sign-in link")).toBeVisible();

  await page.goto(await mailedLink(email));
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/join$/);
  await expect(page.getByRole("heading", { name: role === "driver" ? /^Join .+ as Driver$/ : /^Join .+ as Mechanic$/ })).toBeVisible();
  await expect(page.getByText(`You're signed in as ${email}.`)).toBeVisible();
  await page.getByRole("button", { name: "Join", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/${SHOP}/`));
  const cookies = await page.context().cookies();
  expect(cookies.map((c) => c.name)).not.toContain("mw-join-token");

  // Off the team again, as the owner would do it.
  const used = await exactlyOne(
    db.from("memberships").select("id").eq("tenant_id", tenantId).eq("role", role)
      .order("created_at", { ascending: false }).limit(1),
  );
  if (used.error) throw used.error;
  const { error } = await db.rpc("remove_member", { p_membership_id: used.data.id });
  expect(error).toBeNull();
});

/**
 * What Supabase Auth (v2.197.0, redirectErrors()) puts on the way back from a
 * cancelled sign-in: the same error in the query and once more after the #.
 */
const CANCELLED = "error=access_denied&error_description=The+user+denied+the+request";
const CANT = "We couldn't sign you in that way. If you already use this app, sign in the same way as before.";
const tokenKept = async (page: Page) =>
  (await page.context().cookies()).some((c) => c.name === "mw-join-token");

async function withPassword(page: Page) {
  await page.getByLabel("Email").fill(demo.bigOwner);
  await page.getByLabel("Password").fill(demoPassword());
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test("a cancelled Google or LINE sign-in keeps the invitation, and another way in leads to it", async ({ page }) => {
  const { token } = await makeLink("staff");
  await openLink(page, token);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();

  await page.goto(`/auth/callback?next=%2Fjoin&${CANCELLED}#${CANCELLED}&sb=`);
  await expect(page.getByText(CANT)).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
  await expect(page.getByText("This link no longer works.")).toHaveCount(0);
  expect(page.url()).not.toContain("access_denied");
  expect(await tokenKept(page), "the invitation's cookie").toBe(true);

  await withPassword(page);
  await expect(page.getByText("You're already in this shop.")).toBeVisible();
});

test("an emailed link that failed, its error after the #: by /login to the invitation, signed out and signed in", async ({ page }) => {
  const { token } = await makeLink("staff");
  await openLink(page, token);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
  const failed = `/auth/confirm?next=%2Fjoin&${CANCELLED}#${CANCELLED}&sb=`;

  await page.goto(failed);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/login\?error=link&next=%2Fjoin/);
  await withPassword(page);
  await expect(page.getByText("You're already in this shop.")).toBeVisible();

  // Signed in, /login goes straight on.
  await page.goto(failed);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("You're already in this shop.")).toBeVisible();
  await expect(page).toHaveURL(/\/join$/);
  expect(await tokenKept(page), "the invitation's cookie").toBe(true);
});

test("Use another account ends this device's session alone", async ({ page }) => {
  // `db` is the same person, signed in on another device.
  const { db, token } = await makeLink("staff");
  await openLink(page, token);
  await withPassword(page);
  await expect(page.getByText("You're already in this shop.")).toBeVisible();

  await page.getByRole("button", { name: "Use another account" }).click();
  await expect(page).toHaveURL(/\/join\?switch=1$/);
  await expect(page.getByText("Sign in to see this invitation.")).toBeVisible();
  const cookies = await page.context().cookies();
  expect(cookies.filter((c) => /-auth-token/.test(c.name))).toEqual([]);

  expect(await sessionAlive(db), "the other device's session").toBe(true);
});
