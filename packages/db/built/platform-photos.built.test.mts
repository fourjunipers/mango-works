/**
 * A customer's documents in the built platform app: the photos and the
 * passport number on the customer's page, the form, an order, the merge and
 * the delete page, pressed in the installed Chrome at 375 and 1280 px, in
 * English and Thai, with Google played by the pretend Drive
 * (testing/pretend-drive.mjs). No real Google, no real document: every
 * person, number and picture is made up here.
 *
 * - Switched off for the site: nothing of it shows anywhere.
 * - No Drive connected: the way to Settings; the number works all the same.
 * - Where the number is and where it isn't: the pages' HTML for owner, staff
 *   and mechanic, every address the browser asked for, the server's output,
 *   the history and the customer's row.
 *
 * Heavy: npm run test:built-apps -w @mango/db -- platform-photos, with the
 * stack up and every migration loaded. MW_BUILT_SKIP_BUILD=1 serves the
 * build that is there; MW_FILES_SCREENS=<folder> keeps the pictures.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect as see, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildApp,
  builtAppEnv,
  freePort,
  servedOrigin,
  startBuiltApp,
  startPassThroughProxy,
  type RunningApp,
} from "../testing/built-app.mts";
import { Jar, steps } from "../testing/built-sign-in-steps.mts";
import { addPasswordUser } from "../testing/password-user.ts";
import { pretendCode } from "../testing/pretend-drive.mjs";
import { withStackDb } from "../testing/stack.mts";

const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), name: `Photos ${run}`, slug: `photos-${run}` };
const SCREENS = process.env.MW_FILES_SCREENS;
const ROLES = ["owner", "staff", "mechanic", "driver"] as const;
type Role = (typeof ROLES)[number];
const email = (role: Role) => `built-photos-${role}-${run}@example.test`;
const PASSWORD = randomBytes(18).toString("base64url");
const DB_SECRET = randomBytes(32).toString("hex");
const FILES_ENV = {
  FILES_GOOGLE_CLIENT_ID: "pretend-client.apps.example.test",
  FILES_GOOGLE_CLIENT_SECRET: `made-up-${randomBytes(12).toString("hex")}`,
  FILES_KEYS: `k1:${randomBytes(32).toString("base64")}`,
  FILES_DB_SECRET: DB_SECRET,
};
/** Every number typed in this run: none may turn up where it doesn't belong. */
const typed: string[] = [];
const invented = () => {
  const number = `ZZ${randomBytes(4).toString("hex").toUpperCase()}`;
  typed.push(number);
  return number;
};
const PHONE = { width: 375, height: 812 };
const DESKTOP = { width: 1280, height: 900 };

const folder = mkdtempSync(join(tmpdir(), "mw-built-photos-"));
const driveFile = join(folder, "drive.json");
const inDrive = () =>
  Object.values((JSON.parse(readFileSync(driveFile, "utf8")) as { files: Record<string, { mimeType: string; name: string }> }).files).filter(
    (file) => file.mimeType === "image/jpeg",
  );
const rows = async <T extends object>(text: string, values: unknown[] = []) =>
  (await withStackDb((c) => c.query<T>(text, values))).rows;
const customer = async (name: string) =>
  (await rows<{ id: string }>("insert into platform.customers (tenant_id, full_name) values ($1, $2) returning id", [SHOP.id, name]))[0].id;
const files = (id: string) =>
  rows<{ id: string; file_type: string; state: string }>("select id, file_type, state from platform.files where record_id = $1 order by created_at", [id]);

let proxy: http.Server;
let app: RunningApp;
let env: NodeJS.ProcessEnv;
let port = 0;
let output = "";
let browser: Browser;
const jars = Object.fromEntries(ROLES.map((role) => [role, new Jar()])) as Record<Role, Jar>;
const { post, get } = steps(() => app);
const path = (rest: string) => `/${SHOP.slug}${rest}`;

async function start(more: Record<string, string>) {
  if (app) {
    output += app.output();
    await app.stop();
  }
  app = await startBuiltApp("platform", port, env, undefined, undefined, { pretendDrive: driveFile, more });
}

/** Every address a browser of this run asked for, and what its pages wrote to the console. */
const asked: string[] = [];
const said: string[] = [];
async function open(role: Role = "owner", { locale = "en", size = PHONE } = {}): Promise<Page> {
  const phone = size === PHONE;
  const context = await browser.newContext({ viewport: size, hasTouch: phone, isMobile: phone, deviceScaleFactor: 1 });
  await context.addCookies([
    ...jars[role]
      .header()
      .split("; ")
      .map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), url: app.origin })),
    { name: "mw_locale", value: locale, url: app.origin },
  ]);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on("request", (request) => asked.push(request.url()));
  page.on("console", (message) => said.push(message.text()));
  return page;
}
const go = (page: Page, rest: string) => page.goto(`${app.origin}${path(rest)}`, { waitUntil: "networkidle" });

/** The rules of every staff screen, and its picture. */
async function holds(page: Page, name: string) {
  const seen = await page.evaluate(() => {
    const main = document.querySelector("main") ?? document.body;
    const small: string[] = [];
    for (const el of main.querySelectorAll<HTMLElement>("button, a.inline-flex, label.inline-flex, label:has(input[type=radio])")) {
      const box = el.getBoundingClientRect();
      if (box.width === 0 && box.height === 0) continue;
      if (box.height < 43.5) small.push(`${el.tagName} "${(el.innerText || "").slice(0, 30)}" ${Math.round(box.height)}px`);
    }
    return { small, wide: document.documentElement.scrollWidth - window.innerWidth, text: main.innerText };
  });
  if (SCREENS) {
    mkdirSync(SCREENS, { recursive: true });
    await page.screenshot({ path: join(SCREENS, `${name}.png`), fullPage: true });
  }
  expect(seen.small, `${name}: smaller than 44 px`).toEqual([]);
  expect(seen.wide, `${name}: wider than the screen`).toBeLessThanOrEqual(0);
  expect(/[\u2013\u2014]/.test(seen.text), `${name}: a dash`).toBe(false);
  return seen.text;
}
/** One address at both widths in both languages; `more` runs before the picture. */
async function look(name: string, rest: string, more?: (page: Page) => Promise<void>) {
  const texts: Record<string, string> = {};
  for (const locale of ["en", "th"])
    for (const size of [PHONE, DESKTOP]) {
      const page = await open("owner", { locale, size });
      await go(page, rest);
      if (more) await more(page);
      texts[`${locale}-${size.width}`] = await holds(page, `${name}-${locale}-${size.width}`);
      await page.context().close();
    }
  expect(texts["th-375"]).toMatch(/[\u0e00-\u0e7f]/);
  return texts;
}

/** A made-up document, drawn by a canvas: no real one is ever used. */
async function madeUp(page: Page, name: string, colour = "#0a6") {
  const bytes = await page.evaluate(async (fill) => {
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [900, 640];
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, 900, 640);
    ctx.fillStyle = "#fff";
    ctx.font = "56px sans-serif";
    ctx.fillText("INVENTED DOCUMENT", 120, 330);
    const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!), "image/jpeg", 0.9));
    return [...new Uint8Array(await blob.arrayBuffer())];
  }, colour);
  return { name, mimeType: "image/jpeg", buffer: Buffer.from(bytes) };
}
const camera = (page: Page) => page.getByLabel("Take photo");
const gallery = (page: Page) => page.getByLabel("Choose from phone");
const documents = (page: Page) => page.getByRole("main").getByRole("listitem");

beforeAll(async () => {
  proxy = await startPassThroughProxy();
  port = Number(process.env.MW_BUILT_PLATFORM_PORT ?? (await freePort()));
  env = builtAppEnv(servedOrigin(port));
  if (process.env.MW_BUILT_SKIP_BUILD !== "1") await buildApp("platform", env);
  // The installed Chrome: a fallback would pass for what staff use.
  browser = await chromium.launch({ channel: "chrome", headless: true });
  await withStackDb(async (c) => {
    await c.query("begin");
    await c.query(
      `insert into platform.tenants (id, name, slug, country, currency, locale) values ($1, $2, $3, 'TH', 'THB', 'th-TH')`,
      [SHOP.id, SHOP.name, SHOP.slug],
    );
    await c.query(
      `insert into platform.locations (tenant_id, name, is_default, timezone) values ($1, 'Main', true, 'Asia/Bangkok')`,
      [SHOP.id],
    );
    // Slot 1, as platform-files.built.test.mts: one built file runs at a time.
    await c.query(
      `insert into platform_private.server_secrets (name, slot, secret_hash) values ('files', 1, decode($1, 'hex'))
       on conflict (name, slot) do update set secret_hash = excluded.secret_hash`,
      [createHash("sha256").update(DB_SECRET, "utf8").digest("hex")],
    );
    await c.query("commit");
  });
  await start({});
  for (const role of ROLES) {
    await addPasswordUser({ email: email(role), password: PASSWORD, name: `Demo ${role}` });
    expect((await post("/auth/api/sign-in/email", { email: email(role), password: PASSWORD }, jars[role])).status).toBe(200);
    await rows(
      `insert into platform.memberships (tenant_id, user_id, role) select $1, id, $3 from better_auth."user" where email = $2`,
      [SHOP.id, email(role), role],
    );
  }
}, 900_000);

afterAll(async () => {
  await browser?.close();
  await app?.stop();
  proxy?.close();
  rmSync(folder, { recursive: true, force: true });
  await withStackDb(async (c) => {
    await c.query("begin");
    await c.query("set local lock_timeout = '5s'");
    await c.query("delete from platform_private.server_secrets where name = 'files' and slot = 1");
    // Kept rows (history, files and their log): a test's own shop may go.
    await c.query("set local session_replication_role = replica");
    for (const table of ["audit_events", "file_access_log", "files"])
      await c.query(`delete from platform.${table} where tenant_id = $1`, [SHOP.id]);
    await c.query("set local session_replication_role = origin");
    await c.query("delete from platform.tenants where id = $1", [SHOP.id]);
    const users = (await c.query<{ id: string }>(`select id from better_auth."user" where email like '%' || $1 || '%'`, [run])).rows.map((r) => r.id);
    await c.query(`delete from better_auth.verification where value like '%' || $1 || '%' or identifier like '%' || $1 || '%'`, [run]);
    await c.query(`delete from better_auth.session where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth.account where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [users]);
    await c.query("delete from public.profiles where id = any($1::uuid[])", [users]);
    await c.query("delete from platform.users where id = any($1::uuid[])", [users]);
    await c.query("commit");
  });
});

it("switched off for the site: nothing of it on any page of a customer", async () => {
  const [one, two] = [await customer("Plain Person"), await customer("Plain Person")];
  for (const rest of [`/customers/${one}`, `/customers/${one}/edit`, "/customers/new", `/customers/${one}/merge/${two}`, `/customers/${one}/delete`, "/new-order"]) {
    const page = await open();
    await go(page, rest);
    await see(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await page.getByRole("main").innerText(), rest).not.toMatch(/passport number|photo|google|^documents$/im);
    await page.context().close();
  }
}, 180_000);

describe("switched on", () => {
  let dana = "";
  const number = invented();
  beforeAll(() => start(FILES_ENV), 180_000);

  it("no Drive yet: the way to Settings, no button; the passport number is typed, saved and shown", async () => {
    dana = await customer("Dana Demo");
    const page = await open();
    await go(page, `/customers/${dana}`);
    await see(page.getByRole("link", { name: "Connect Google Drive in Settings to add photos." })).toHaveAttribute("href", path("/settings/files"));
    await see(camera(page)).toHaveCount(0);
    await go(page, `/customers/${dana}/edit`);
    await page.getByLabel("Passport number").fill(number);
    await page.getByRole("button", { name: "Save customer" }).click();
    await see(page.getByTestId("passport-number")).toHaveText(number);
    await page.context().close();
    await look("customer-no-drive", `/customers/${dana}`);
    const [row] = await rows<{ passport_number: string }>("select passport_number from platform.customers where id = $1", [dana]);
    expect(row.passport_number).toMatch(/^[0-9a-f]{32}:v1[.]k1[.]/);
    expect(row.passport_number).not.toContain(number);
  }, 240_000);

  it("the owner connects the pretend Drive", async () => {
    const answer = await post("/api/storage/google/connect", { shop: SHOP.slug }, jars.owner);
    expect(answer.status).toBe(200);
    const url = new URL(((await answer.json()) as { url: string }).url);
    const code = pretendCode({ sub: `1${run}`, email: `owner-${run}@drive.test`, challenge: url.searchParams.get("code_challenge")! });
    const back = await get(`/api/storage/google/callback?state=${url.searchParams.get("state")}&code=${encodeURIComponent(code)}`, jars.owner);
    expect(back.location).toBe(`${app.origin}${path("/settings/files?files=connected")}`);
  }, 60_000);

  it("a phone: a photo is taken on the customer's page, opened and deleted", async () => {
    const page = await open("staff");
    await go(page, `/customers/${dana}`);
    await see(gallery(page)).toHaveAttribute("accept", /application\/pdf/);
    await see(camera(page)).toHaveAttribute("capture", "environment");
    await camera(page).setInputFiles(await madeUp(page, "camera.jpg"));
    await see(page.getByRole("link", { name: /^Open/ })).toHaveCount(1);
    await gallery(page).setInputFiles(await madeUp(page, "line.jpg", "#46a"));
    await see(page.getByRole("link", { name: /^Open/ })).toHaveCount(2);
    expect((await files(dana)).map((f) => f.state)).toEqual(["ready", "ready"]);
    expect(inDrive()).toHaveLength(2);
    // A photo stays on "Still to delete" until 5 minutes after it was sent: sent a while ago.
    await rows("update platform.files set last_send_at = last_send_at - interval '10 minutes' where record_id = $1", [dana]);
    const [tab] = await Promise.all([page.context().waitForEvent("page"), page.getByRole("link", { name: /^Open/ }).first().click()]);
    await tab.waitForLoadState("load");
    expect(await tab.evaluate(() => document.contentType)).toBe("image/jpeg");
    await tab.close();
    await page.context().close();
    const texts = await look("customer-documents", `/customers/${dana}`);
    expect(texts["en-375"]).toContain(number);

    const again = await open("staff");
    await go(again, `/customers/${dana}`);
    again.once("dialog", (dialog) => void dialog.accept());
    await again.getByRole("button", { name: /^Delete/ }).first().click();
    await see(again.getByRole("link", { name: /^Open/ })).toHaveCount(1);
    await see.poll(() => inDrive().length).toBe(1);
    await again.context().close();
  }, 300_000);

  it("a new customer: photos chosen before saving are sent after it", async () => {
    const page = await open();
    await go(page, "/customers/new");
    await page.getByLabel("Name", { exact: true }).fill("Nils Newcomer");
    await page.getByLabel("Passport number").fill(invented());
    await camera(page).setInputFiles(await madeUp(page, "one.jpg"));
    await gallery(page).setInputFiles(await madeUp(page, "two.jpg", "#a40"));
    await see(documents(page)).toHaveCount(2);
    await holds(page, "new-customer-photos-en-375");
    await page.getByRole("button", { name: "Save customer" }).click();
    await page.waitForURL(/\/customers\/[0-9a-f-]{36}/);
    await see(page.getByRole("link", { name: /^Open/ })).toHaveCount(2);
    await page.context().close();
    await look("new-customer", "/customers/new");
  }, 240_000);

  it("New order: the same field once the customer is saved, and the number is not on the page", async () => {
    const mine = invented();
    const page = await open();
    await go(page, "/new-order");
    await see(camera(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Add a new customer" }).click();
    await page.getByLabel("Name", { exact: true }).fill("Olga Order");
    await page.getByRole("button", { name: "Save customer" }).click();
    await see(page.getByTestId("new-customer")).toHaveText("Olga Order");
    await camera(page).setInputFiles(await madeUp(page, "order.jpg"));
    await see(page.getByRole("link", { name: /^Open/ })).toHaveCount(1);
    await holds(page, "new-order-photos-en-375");
    const [{ id }] = await rows<{ id: string }>("select id from platform.customers where tenant_id = $1 and full_name = 'Olga Order'", [SHOP.id]);
    expect(await files(id)).toHaveLength(1);
    await go(page, `/customers/${id}/edit`);
    await page.getByLabel("Passport number").fill(mine);
    await page.getByRole("button", { name: "Save customer" }).click();
    await see(page.getByTestId("passport-number")).toHaveText(mine);
    // An order that names them, and every list they are on.
    const [order] = await rows<{ id: string }>(
      `insert into platform.orders (tenant_id, number, code, status, channel, mode, currency, customer_id)
       values ($1, 1, 'ABPHTS', 'draft', 'walk_in', 'staff', 'THB', $2) returning id`,
      [SHOP.id, id],
    );
    for (const rest of ["/customers", "/customers?q=Olga", "/orders", `/orders/${order.id}`, "/new-order", "/dashboard"]) {
      const answer = await get(path(rest), jars.owner);
      expect(answer.html, rest).not.toContain(mine);
    }
    await go(page, `/orders/${order.id}`);
    expect(await page.content()).toContain("Olga Order");
    expect(await page.content()).not.toContain(mine);
    await page.context().close();
  }, 240_000);

  it("who gets the number: owner and staff on its pages; a mechanic and a driver nothing of it, nor a photo", async () => {
    for (const rest of [`/customers/${dana}`, `/customers/${dana}/edit`]) {
      for (const role of ["owner", "staff"] as const) expect((await get(path(rest), jars[role])).html, `${role} ${rest}`).toContain(number);
      for (const role of ["mechanic", "driver"] as const) {
        const page = await open(role);
        await go(page, rest);
        const html = await page.content();
        expect(html, `${role} ${rest}`).not.toContain(number);
        expect(await page.locator("body").innerText(), `${role} ${rest}`).not.toMatch(/passport|Take photo/i);
        await page.context().close();
      }
    }
    const [photo] = (await files(dana)).filter((f) => f.state === "ready");
    for (const role of ["mechanic", "driver"] as const) {
      const answer = await fetch(`${app.origin}/api/files/${photo.id}?shop=${SHOP.slug}`, {
        redirect: "manual",
        headers: { cookie: jars[role].header(), "sec-fetch-site": "same-origin" },
      });
      expect(answer.status, role).not.toBe(200);
    }
  }, 180_000);

  it("merge: the page asks which number stays, and does nothing until it is chosen", async () => {
    const [one, two] = [invented(), invented()];
    const ids = [await customer("Mia Merge"), await customer("Mia Merge")];
    for (const [i, id] of ids.entries()) {
      const page = await open();
      await go(page, `/customers/${id}/edit`);
      await page.getByLabel("Passport number").fill([one, two][i]);
      await page.getByRole("button", { name: "Save customer" }).click();
      await see(page.getByTestId("passport-number")).toHaveText([one, two][i]);
      if (i === 1) {
        await camera(page).setInputFiles(await madeUp(page, "merge.jpg"));
        await see(page.getByRole("link", { name: /^Open/ })).toHaveCount(1);
      }
      await page.context().close();
    }
    const merge = `/customers/${ids[0]}/merge/${ids[1]}`;
    const texts = await look("merge-numbers", merge);
    for (const words of ["Which passport number stays?", one, two, "1 document photo moves."]) expect(texts["en-375"]).toContain(words);
    const page = await open();
    await go(page, merge);
    const press = page.getByRole("button", { name: "Merge", exact: true });
    await press.click();
    await see(page.getByText("Choose which passport number stays.")).toBeVisible();
    await holds(page, "merge-not-chosen-en-375");
    expect(await rows("select 1 from platform.customers where id = $1 and merged_into_id is not null", [ids[1]])).toEqual([]);
    await page.getByTestId("merge-number").getByRole("radio").nth(1).check();
    await press.click();
    await see(page.getByTestId("passport-number")).toHaveText(two);
    expect(new URL(page.url()).pathname).toBe(path(`/customers/${ids[0]}`));
    await see(page.getByRole("link", { name: /^Open/ })).toHaveCount(1);
    await page.context().close();
  }, 300_000);

  it("delete: says what goes, and the photo leaves the Drive", async () => {
    const before = inDrive().length;
    const texts = await look("delete-documents", `/customers/${dana}/delete`);
    expect(texts["en-375"]).toContain("The passport number");
    expect(texts["en-375"]).toContain("1 document photo, from Google Drive too");
    const page = await open();
    await go(page, `/customers/${dana}/delete`);
    await page.getByRole("checkbox").first().check();
    await page.getByRole("button", { name: "Delete customer" }).click();
    await see(page.getByTestId("customer-deleted")).toContainText("The customer was deleted.");
    // Gone from Drive with the press itself: no timer, no "Check now".
    expect(inDrive().length).toBe(before - 1);
    await see(page.getByTestId("files-left")).toHaveCount(0);

    // Photos sent a moment ago leave Drive just as soon, but stay listed until 5 minutes after they were sent.
    const [{ id: nils }] = await rows<{ id: string }>("select id from platform.customers where tenant_id = $1 and full_name = 'Nils Newcomer'", [SHOP.id]);
    await go(page, `/customers/${nils}/delete`);
    await page.getByRole("checkbox").first().check();
    await page.getByRole("button", { name: "Delete customer" }).click();
    await see(page.getByTestId("customer-deleted")).toContainText("The customer was deleted.");
    await see(page.getByTestId("files-left")).toContainText("2 photos are being deleted from Google Drive.");
    expect(inDrive().length).toBe(before - 3);
    await holds(page, "deleted-en-375");
    await page.context().close();
  }, 300_000);

  it("no number is in an address, the browser's console, the server's output or the history", async () => {
    const history = (await rows<{ t: string }>("select e::text as t from platform.audit_events e where tenant_id = $1", [SHOP.id])).map((r) => r.t).join("\n");
    expect(history).toContain("passport_number");
    const log = output + app.output();
    expect(typed.length).toBeGreaterThan(4);
    for (const never of typed)
      for (const [where, text] of Object.entries({ addresses: asked.join("\n"), console: said.join("\n"), log, history }))
        expect(text.includes(never), where).toBe(false);
  });
});
