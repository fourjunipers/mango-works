// Neon step 5.8: the proxy reads cookies only (Netlify runs it on the
// Edge), and a page whose cookie cache has gone is sent through
// /auth/refresh, on Node, which reads the session from the database and
// sets a new cache. Against the app built with the switch on.
import { expect, test, type BrowserContext } from "@playwright/test";
import { lineSub, ownClientAddress, playProvider } from "./steps";

test.beforeEach(async ({ context }) => ownClientAddress(context));

const CACHE = /^mw-platform\.session_data(\.\d+)?$/;
const SESSION = /^mw-platform\.session_token$/;

async function cookieNames(context: BrowserContext, name: RegExp) {
  return (await context.cookies()).filter((c) => name.test(c.name));
}

async function drop(context: BrowserContext, name: RegExp) {
  for (const cookie of await cookieNames(context, name))
    await context.clearCookies({ name: cookie.name });
  expect(await cookieNames(context, name)).toEqual([]);
}

test("the cookie cache gone: still signed in on the same page, through /auth/refresh, with a new cache; the session gone: /login", async ({ page, context }) => {
  await playProvider(page, "line", { sub: lineSub("cache") });
  await page.goto("/login");
  await page.getByRole("button", { name: "Continue with LINE" }).click();
  await expect(page.getByText("You're not in a shop yet")).toBeVisible();
  expect(await cookieNames(context, CACHE)).not.toEqual([]);
  expect(await cookieNames(context, SESSION)).toHaveLength(1);

  // Only the cache cookie goes; the session cookie stays.
  await drop(context, CACHE);
  const refreshes: string[] = [];
  // The context's requests, not the page's: a service worker (the
  // platform's) makes a navigation's network requests itself. Counted are
  // the hops of a redirect chain to /auth/refresh (Playwright also lists a
  // service worker's hop on its own, outside the chain).
  context.on("request", (r) => {
    if (new URL(r.url()).pathname === "/auth/refresh" && r.redirectedFrom()) refreshes.push(r.url());
  });
  await page.goto("/?from=test");
  await expect(page.getByText("You're not in a shop yet")).toBeVisible();
  const landed = new URL(page.url());
  expect(landed.pathname + landed.search).toBe("/?from=test");
  expect(refreshes).toHaveLength(1);
  expect(refreshes[0]).toMatch(/^http:.*\/auth\/refresh\?next=%2F%3Ffrom%3Dtest$/);
  // A new cache was set, and the next page needs no refresh.
  expect(await cookieNames(context, CACHE)).not.toEqual([]);
  await page.goto("/");
  await expect(page.getByText("You're not in a shop yet")).toBeVisible();
  expect(refreshes).toHaveLength(1);

  // The session cookie gone (the cache kept): signed out.
  await drop(context, SESSION);
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
});
