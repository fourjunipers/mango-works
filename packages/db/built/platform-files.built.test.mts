/**
 * File storage parts 1 and 2 in the built platform app (the building plan, revision
 * 2, sections 4 and 12): its real `npm run build` and `next start` against
 * the local new stack, with Google played by the pretend Drive
 * (testing/pretend-drive.mjs), loaded into `next start` by the harness and
 * by nothing else. No real Google: no client id, no secret, no call.
 *
 * - "With a FILES_ setting missing, nothing of file storage shows anywhere":
 *   the same build, started without one of the five, answers 404 on every
 *   route of file storage.
 * - With all five: the owner connects (the cookie, the return, the token
 *   sealed, the folders), the hourly timer's route wants its password, and
 *   Disconnect sends nothing to Google.
 * - Part 2: a photo is sent, opened and deleted through the built routes;
 *   only our own page may open one; the file is in the pretend Drive and
 *   then gone from it.
 * - Nothing secret is in the server's output, and the pretend Drive is in no
 *   file of the build.
 *
 * Heavy (a production build): npm run test:built-apps -w @mango/db, with the
 * stack up and every migration loaded. MW_BUILT_SKIP_BUILD=1 serves the
 * build that is there.
 */
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  REPO,
  buildApp,
  builtAppEnv,
  freePort,
  servedOrigin,
  startBuiltApp,
  startPassThroughProxy,
  type RunningApp,
} from "../testing/built-app.mts";
import { Jar, steps } from "../testing/built-sign-in-steps.mts";
import { pretendCode } from "../testing/pretend-drive.mjs";
import { pretendDriveInBuild } from "../testing/pretend-drive-names.mts";
import { withStackDb } from "../testing/stack.mts";

const run = randomUUID().slice(0, 8);
const A = { id: randomUUID(), name: `Files A ${run}`, slug: `files-a-${run}` };
const B = { id: randomUUID(), name: `Files B ${run}`, slug: `files-b-${run}` };
const OTHER_USER = randomUUID();
const CUSTOMER = randomUUID();
/** An invented photo: a JPEG's first bytes, then noise. Never a real document. */
const PHOTO = Buffer.concat([
  // As a canvas makes a JPEG: the first bytes, a JFIF segment, the start of the picture's data.
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xda, 0, 2]),
  randomBytes(40_000).map((b) => (b === 0xff ? 0xfe : b)),
]);
const PRINT = createHash("sha256").update(PHOTO).digest("hex");
const EMAIL = `built-files-${run}@example.test`;
const PASSWORD = randomBytes(18).toString("base64url");

/** Made up for this run; none is a real client, key or secret. */
const DB_SECRET = randomBytes(32).toString("hex");
const CLIENT_SECRET = `made-up-${randomBytes(12).toString("hex")}`;
const FILES_ENV = {
  FILES_GOOGLE_CLIENT_ID: "pretend-client.apps.example.test",
  FILES_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  FILES_KEYS: `k1:${randomBytes(32).toString("base64")}`,
  FILES_DB_SECRET: DB_SECRET,
};
/** As lib/security-headers.ts sends it for a PDF. */
const PDF_POLICY = "default-src 'none'; sandbox; frame-ancestors 'none'";
const TIMER_PASSWORD = createHmac("sha256", Buffer.from(DB_SECRET, "hex"))
  .update("mango-works files timer v1")
  .digest("hex");
const WHO = { sub: `1${randomBytes(8).readBigUInt64BE().toString().padStart(20, "0")}`, email: `owner-${run}@drive.test` };

const folder = mkdtempSync(join(tmpdir(), "mw-built-files-"));
const driveFile = join(folder, "drive.json");
const drive = () =>
  JSON.parse(readFileSync(driveFile, "utf8")) as {
    calls: { method: string; path: string }[];
    refreshTokens: Record<string, unknown>;
    files: Record<string, { bytes?: string; mimeType: string; name: string }>;
  };
const photosInDrive = () => Object.values(drive().files).filter((f) => f.mimeType === "image/jpeg");

/**
 * A made-up PDF of one page: a green field and the words PDF SHOWN, so a
 * screenshot says at a glance whether a browser showed it.
 */
function madeUpPdf(): Buffer {
  const stream = "0 0.7 0.2 rg 40 300 520 400 re f 1 1 1 rg BT /F1 48 Tf 110 480 Td (PDF SHOWN) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let text = "%PDF-1.4\n";
  const at: number[] = [];
  objects.forEach((body, i) => {
    at.push(text.length);
    text += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of at) text += `${String(offset).padStart(10, "0")} 00000 n \n`;
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text, "latin1");
}

const sendPhoto = (shop: string, more: { origin?: string; cookie?: string; bytes?: Buffer; name?: string; type?: string } = {}) => {
  const form = new FormData();
  form.set("shop", shop);
  form.set("recordKind", "customer");
  form.set("recordId", CUSTOMER);
  form.set("fileType", "passport");
  form.set("fingerprint", createHash("sha256").update(more.bytes ?? PHOTO).digest("hex"));
  form.set("file", new Blob([new Uint8Array(more.bytes ?? PHOTO)], { type: more.type ?? "image/jpeg" }), more.name ?? "passport.jpg");
  return fetch(`${app.origin}/api/files`, {
    method: "POST",
    redirect: "manual",
    headers: { origin: more.origin ?? app.origin, cookie: more.cookie ?? jar.header() },
    body: form,
  });
};
const openPhoto = (id: string, shop: string, site: string | null = "same-origin") =>
  fetch(`${app.origin}/api/files/${id}?shop=${shop}`, {
    redirect: "manual",
    headers: { cookie: jar.header(), ...(site ? { "sec-fetch-site": site } : {}) },
  });
const logLines = async (id: string) =>
  (await withStackDb((c) => c.query<{ action: string }>("select action from platform.file_access_log where file_id = $1 order by id", [id]))).rows.map((r) => r.action);
const fileState = async (id: string) =>
  (await withStackDb((c) => c.query<{ state: string }>("select state from platform.files where id = $1", [id]))).rows[0]?.state;

let proxy: http.Server;
let app: RunningApp;
let env: NodeJS.ProcessEnv;
let port = 0;
let output = "";
const jar = new Jar();
const { post, get, lastMail } = steps(() => app);

const connection = async (tenant: string) =>
  (
    await withStackDb((c) =>
      c.query<{ state: string; token: string | null; root_folder_id: string | null; account_email: string }>(
        `select state, token, root_folder_id, account_email
         from platform_private.storage_connections where tenant_id = $1`,
        [tenant],
      ),
    )
  ).rows[0];

async function start(files: Record<string, string>) {
  if (app) {
    output += app.output();
    await app.stop();
  }
  app = await startBuiltApp("platform", port, env, undefined, undefined, {
    pretendDrive: driveFile,
    more: files,
  });
}

beforeAll(async () => {
  proxy = await startPassThroughProxy();
  port = Number(process.env.MW_BUILT_PLATFORM_PORT ?? (await freePort()));
  env = builtAppEnv(servedOrigin(port));
  if (process.env.MW_BUILT_SKIP_BUILD !== "1") await buildApp("platform", env);

  await withStackDb(async (c) => {
    await c.query("begin");
    for (const s of [A, B]) {
      await c.query(
        `insert into platform.tenants (id, name, slug, country, currency, locale)
         values ($1, $2, $3, 'PT', 'EUR', 'pt-PT')`,
        [s.id, s.name, s.slug],
      );
      await c.query(
        `insert into platform.locations (tenant_id, name, is_default, timezone)
         values ($1, 'Main', true, 'Europe/Lisbon')`,
        [s.id],
      );
    }
    await c.query("insert into platform.customers (id, tenant_id, full_name) values ($1, $2, 'Invented Person')", [CUSTOMER, A.id]);
    await c.query("insert into platform.users (id, email) values ($1, $2)", [
      OTHER_USER,
      `built-files-other-${run}@example.test`,
    ]);
    await c.query("insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, 'owner')", [
      B.id,
      OTHER_USER,
    ]);
    // Slot 1: the tests of apps/platform use slot 2.
    await c.query(
      `insert into platform_private.server_secrets (name, slot, secret_hash)
       values ('files', 1, decode($1, 'hex'))
       on conflict (name, slot) do update set secret_hash = excluded.secret_hash`,
      [createHash("sha256").update(DB_SECRET, "utf8").digest("hex")],
    );
    await c.query("commit");
  });

  // First without one of the five settings.
  const { FILES_KEYS: _none, ...missing } = FILES_ENV;
  void _none;
  await start(missing);

  // One owner of shop A, signed in through the app.
  expect((await post("/auth/api/sign-up/email", { email: EMAIL, password: PASSWORD, name: "Files" })).status).toBe(200);
  await get(lastMail(EMAIL).url);
  expect((await post("/auth/api/sign-in/email", { email: EMAIL, password: PASSWORD }, jar)).status).toBe(200);
  await withStackDb((c) =>
    c.query(
      `insert into platform.memberships (tenant_id, user_id, role)
       select $1, id, 'owner' from better_auth."user" where email = $2`,
      [A.id, EMAIL],
    ),
  );
}, 900_000);

afterAll(async () => {
  if (app) {
    output += app.output();
    await app.stop();
  }
  proxy?.close();
  rmSync(folder, { recursive: true, force: true });
  await withStackDb(async (c) => {
    await c.query("begin");
    await c.query("set local lock_timeout = '5s'");
    await c.query("delete from platform_private.server_secrets where name = 'files' and slot = 1");
    await c.query("set local session_replication_role = replica");
    await c.query("delete from platform.audit_events where tenant_id = any($1::uuid[])", [[A.id, B.id]]);
    await c.query("set local session_replication_role = origin");
    await c.query("delete from platform.tenants where id = any($1::uuid[])", [[A.id, B.id]]);
    const made = await c.query<{ id: string }>(`select id from better_auth."user" where email like '%' || $1 || '%'`, [run]);
    const users = [OTHER_USER, ...made.rows.map((r) => r.id)];
    await c.query(`delete from better_auth.verification where value like '%' || $1 || '%' or identifier like '%' || $1 || '%'`, [run]);
    await c.query(`delete from better_auth.session where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth.account where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [users]);
    await c.query("delete from public.profiles where id = any($1::uuid[])", [users]);
    await c.query("delete from platform.users where id = any($1::uuid[])", [users]);
    await c.query("commit");
  });
});

describe("with a FILES_ setting missing, nothing of file storage is there", () => {
  it("every route of file storage is a 404, for the owner and for the timer, and nothing is stored", async () => {
    expect((await post("/api/storage/google/connect", { shop: A.slug }, jar)).status).toBe(404);
    expect((await post("/api/storage/google/disconnect", { shop: A.slug }, jar)).status).toBe(404);
    expect((await get("/api/storage/google/callback?state=x&code=y", jar)).status).toBe(404);
    const timer = await fetch(`${app.origin}/api/storage/work`, {
      method: "POST",
      headers: { authorization: `Bearer ${TIMER_PASSWORD}` },
    });
    expect(timer.status).toBe(404);
    // Part 2.
    expect((await sendPhoto(A.slug)).status).toBe(404);
    expect((await openPhoto(randomUUID(), A.slug)).status).toBe(404);
    expect((await post(`/api/files/${randomUUID()}/delete`, { shop: A.slug }, jar)).status).toBe(404);
    expect((await post(`/api/files/${randomUUID()}/gone`, { shop: A.slug }, jar)).status).toBe(404);
    expect((await withStackDb((c) => c.query("select 1 from platform.files where tenant_id = $1", [A.id]))).rows).toEqual([]);
    expect(await connection(A.id)).toBeUndefined();
    expect(jar.names()).not.toContain("mw_drive_connect");
  });
});

describe("with all five settings, against the pretend Drive", () => {
  let url: URL;

  beforeAll(async () => {
    await start(FILES_ENV);
  }, 180_000);

  it("Connect is refused from another site, signed out, and for a shop the person does not own", async () => {
    const foreign = await fetch(`${app.origin}/api/storage/google/connect`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json", origin: "https://evil.example", cookie: jar.header() },
      body: JSON.stringify({ shop: A.slug }),
    });
    expect(foreign.status).toBe(403);
    expect(foreign.headers.getSetCookie().join()).not.toContain("mw_drive_connect");

    const signedOut = await post("/api/storage/google/connect", { shop: A.slug });
    expect(signedOut.status).not.toBe(200);
    expect(signedOut.headers.getSetCookie().join()).not.toContain("mw_drive_connect");

    expect((await post("/api/storage/google/connect", { shop: B.slug }, jar)).status).toBe(404);
    expect((await post("/api/storage/google/connect", { shop: "no-such-shop" }, jar)).status).toBe(404);
    expect(jar.names()).not.toContain("mw_drive_connect");
  });

  it("a signed-out return from Google: to the sign-in page with no code, no state and no next in any address of ours", async () => {
    // The review of 24 Dec 2026, point 4: the proxy used to send this to /login?next=<the return, with code and state>.
    const back = await fetch(`${app.origin}/api/storage/google/callback?code=made-up-code-0123456789&state=${"ab".repeat(32)}`, { redirect: "manual" });
    expect(back.status).toBe(303);
    const to = new URL(back.headers.get("location")!);
    expect(to.pathname).toBe("/login");
    expect(to.search).toBe("");
    expect(back.headers.get("cache-control")).toBe("no-store");
    expect(back.headers.get("referrer-policy")).toBe("no-referrer");
    expect(JSON.stringify([...back.headers])).not.toContain("made-up-code");
  });

  it("Connect answers with Google's address and a cookie only the return address gets", async () => {
    const answer = await fetch(`${app.origin}/api/storage/google/connect`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json", origin: app.origin, cookie: jar.header() },
      body: JSON.stringify({ shop: A.slug }),
    });
    expect(answer.status, await answer.clone().text()).toBe(200);
    const cookie = answer.headers.getSetCookie().find((c) => c.startsWith("mw_drive_connect="))!;
    expect(cookie).toMatch(/; Path=\/api\/storage\/google\/callback/);
    expect(cookie).toMatch(/; HttpOnly/);
    expect(cookie).toMatch(/; SameSite=Lax/i);
    expect(cookie).toMatch(/; Max-Age=600/);
    jar.take(answer);
    const body = (await answer.json()) as { ok: boolean; url: string };
    expect(Object.keys(body).sort()).toEqual(["ok", "url"]);
    url = new URL(body.url);
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("redirect_uri")).toBe(`${app.origin}/api/storage/google/callback`);
    expect(url.searchParams.get("scope")!.split(" ").sort()).toEqual([
      "https://www.googleapis.com/auth/drive.file",
      "https://www.googleapis.com/auth/userinfo.email",
      "openid",
    ]);
    expect(body.url).not.toContain(CLIENT_SECRET);
    expect(answer.headers.get("cache-control")).toBe("no-store");
  });

  it("the return connects the shop, makes its folders, deletes the cookie and passes nothing of Google's on", async () => {
    const code = pretendCode({ ...WHO, challenge: url.searchParams.get("code_challenge")! });
    const state = url.searchParams.get("state")!;
    const back = await get(`/api/storage/google/callback?state=${state}&code=${encodeURIComponent(code)}`, jar);
    expect(back.status).toBe(303);
    expect(back.location).toBe(`${app.origin}/${A.slug}?files=connected`);
    expect(back.setCookies.join()).toMatch(/mw_drive_connect=;.*Max-Age=0/);
    expect(jar.names()).not.toContain("mw_drive_connect");

    const row = await connection(A.id);
    expect(row.state).toBe("connected");
    expect(row.account_email).toBe(WHO.email);
    expect(row.token).toMatch(/^v1[.]k1[.]/);
    expect(row.root_folder_id).toEqual(expect.any(String));
    // The token as Google gave it is in the pretend Drive's own file, and not in our row.
    for (const given of Object.keys(drive().refreshTokens)) expect(JSON.stringify(row)).not.toContain(given);

    // The same return a second time: not ours any more.
    const again = await get(`/api/storage/google/callback?state=${state}&code=${encodeURIComponent(code)}`, jar);
    expect(again.status).toBe(303);
    expect(again.location).toBe(`${app.origin}/?files=state_invalid`);
    expect(await connection(B.id)).toBeUndefined();
  });

  it("the timer's route wants its password, and answers with counts only", async () => {
    const work = (authorization?: string) =>
      fetch(`${app.origin}/api/storage/work`, {
        method: "POST",
        redirect: "manual",
        headers: authorization ? { authorization } : {},
      });
    expect((await work()).status).toBe(401);
    expect((await work(`Bearer ${DB_SECRET}`)).status).toBe(401);
    expect((await work(`Bearer ${"0".repeat(64)}`)).status).toBe(401);
    const done = await work(`Bearer ${TIMER_PASSWORD}`);
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({
      checks: { tried: expect.any(Number), ok: expect.any(Number), disconnected: 0, noAnswer: 0, unreadable: 0, skipped: 0, failed: false },
      files: {
        tried: expect.any(Number),
        finished: expect.any(Number),
        failed: expect.any(Number),
        deleted: expect.any(Number),
        stillToDelete: expect.any(Number),
        leftAlone: expect.any(Number),
        stopped: false,
      },
    });
  });

  describe("a photo (part 2)", () => {
    let fileId = "";

    it("is refused from another site, signed out, for another shop, and when it is HTML named .jpg", async () => {
      expect((await sendPhoto(A.slug, { origin: "https://evil.example" })).status).toBe(403);
      expect((await sendPhoto(A.slug, { cookie: "" })).status).not.toBe(200);
      expect((await sendPhoto(B.slug)).status).toBe(404);
      const html = await sendPhoto(A.slug, { bytes: Buffer.from("<html><script>alert(1)</script></html>"), name: "passport.jpg" });
      expect(html.status).toBe(400);
      expect(await html.json()).toEqual({ ok: false, reason: "not_a_photo" });
      expect(photosInDrive()).toEqual([]);
    });

    it("is sent to the shop's Drive, once, however often it is added", async () => {
      const sent = await sendPhoto(A.slug);
      expect(sent.status, await sent.clone().text()).toBe(200);
      expect(sent.headers.get("cache-control")).toBe("no-store");
      const body = (await sent.json()) as { ok: boolean; fileId: string };
      expect(body).toEqual({ ok: true, fileId: expect.any(String) });
      fileId = body.fileId;
      expect(await fileState(fileId)).toBe("ready");
      const again = await sendPhoto(A.slug);
      expect(await again.json()).toEqual(body);
      const held = photosInDrive();
      expect(held.length).toBe(1);
      expect(Buffer.from(held[0].bytes!, "base64").equals(PHOTO)).toBe(true);
      expect(held[0].name).toMatch(/^\d{4}-\d{2}-\d{2} passport[.]jpg$/);
    });

    it("opens only from our own page: the very bytes, never kept, never sniffed; one log line each", async () => {
      // A picture on another site, a link from one, or the address typed by hand.
      for (const site of ["cross-site", "same-site", "none", null]) {
        const refused = await openPhoto(fileId, A.slug, site);
        expect(refused.status).toBe(403);
      }
      expect((await openPhoto(fileId, B.slug)).status).toBe(404);
      expect(await logLines(fileId)).toEqual([]);

      // A HEAD request or a prefetch opens nothing and writes no log line (the review, point 7).
      const head = await fetch(`${app.origin}/api/files/${fileId}?shop=${A.slug}`, { method: "HEAD", redirect: "manual", headers: { cookie: jar.header(), "sec-fetch-site": "same-origin" } });
      expect(head.status).toBe(405);
      const ahead = await fetch(`${app.origin}/api/files/${fileId}?shop=${A.slug}`, { redirect: "manual", headers: { cookie: jar.header(), "sec-fetch-site": "same-origin", "sec-purpose": "prefetch" } });
      expect(ahead.status).toBe(204);
      expect((await ahead.arrayBuffer()).byteLength).toBe(0);
      expect(await logLines(fileId)).toEqual([]);

      const opened = await openPhoto(fileId, A.slug);
      expect(opened.status).toBe(200);
      expect(opened.headers.get("cache-control")).toBe("no-store");
      expect(opened.headers.get("content-type")).toBe("image/jpeg");
      expect(opened.headers.get("x-content-type-options")).toBe("nosniff");
      expect(opened.headers.get("content-security-policy")).toContain("sandbox");
      expect(opened.headers.get("content-disposition")).toBe('inline; filename="passport.jpg"');
      expect(Buffer.from(await opened.arrayBuffer()).equals(PHOTO)).toBe(true);
      expect(await logLines(fileId)).toEqual(["opened"]);
    });

    it("deleted by hand: gone from the Drive in the same request, it opens no more, and the row is closed 5 minutes after its last send", async () => {
      expect((await post(`/api/files/${fileId}/delete`, { shop: B.slug }, jar)).status).toBe(404);
      // A form on another site can delete nothing, nor say a file is gone.
      for (const path of [`/api/files/${fileId}/delete`, `/api/files/${fileId}/gone`]) {
        const foreign = await fetch(`${app.origin}${path}`, {
          method: "POST",
          redirect: "manual",
          headers: { "content-type": "application/json", origin: "https://evil.example", cookie: jar.header() },
          body: JSON.stringify({ shop: A.slug }),
        });
        expect(foreign.status, path).toBe(403);
      }
      expect(await fileState(fileId)).toBe("ready");
      const done = await post(`/api/files/${fileId}/delete`, { shop: A.slug }, jar);
      expect(done.status, await done.clone().text()).toBe(200);
      // Gone from the Drive at once. The row is closed 5 minutes after its
      // last send (a send may still be on its way): listed until then.
      expect(await done.json()).toEqual({ ok: true, state: "to_delete" });
      expect(await fileState(fileId)).toBe("to_delete");
      expect(photosInDrive()).toEqual([]);
      expect((await openPhoto(fileId, A.slug)).status).toBe(404);
      expect(await logLines(fileId)).toEqual(["opened", "deleted"]);
      // "I deleted it in Drive myself" can't be said yet either.
      const said = await post(`/api/files/${fileId}/gone`, { shop: A.slug }, jar);
      expect(said.status).toBe(409);
      expect(await said.json()).toEqual({ ok: false, reason: "just_sent" });
      // Six minutes later the timer closes it.
      await withStackDb((c) =>
        c.query("update platform.files set last_send_at = last_send_at - interval '6 minutes', last_try_at = last_try_at - interval '6 minutes' where id = $1", [fileId]),
      );
      const timer = await fetch(`${app.origin}/api/storage/work`, { method: "POST", headers: { authorization: `Bearer ${TIMER_PASSWORD}` } });
      expect(((await timer.json()) as { files: { deleted: number } }).files.deleted).toBe(1);
      expect(await fileState(fileId)).toBe("deleted");
    });
  });

  describe("a PDF", () => {
    let pdfId = "";
    const pdf = madeUpPdf();

    it("is sent as it is, and comes back as a PDF with a policy under which a browser shows it and nothing in it runs", async () => {
      const sent = await sendPhoto(A.slug, { bytes: pdf, name: "visa.pdf", type: "application/pdf" });
      expect(sent.status, await sent.clone().text()).toBe(200);
      pdfId = ((await sent.json()) as { fileId: string }).fileId;
      const opened = await openPhoto(pdfId, A.slug);
      expect(opened.status).toBe(200);
      expect(opened.headers.get("content-type")).toBe("application/pdf");
      expect(opened.headers.get("cache-control")).toBe("no-store");
      expect(opened.headers.get("x-content-type-options")).toBe("nosniff");
      expect(opened.headers.get("content-security-policy")).toBe(PDF_POLICY);
      expect(Buffer.from(await opened.arrayBuffer()).equals(pdf)).toBe(true);
    });

    // A look with the browsers installed on this machine, on request:
    // MW_BUILT_LOOK=<folder> gets one screenshot per browser and policy, and
    // look.json. Opened in a new tab from our own page, as part 3 will do it.
    it.skipIf(!process.env.MW_BUILT_LOOK)("a look: opened in a new tab from our own page, in the installed Edge and Chrome", async () => {
      const out = process.env.MW_BUILT_LOOK!;
      mkdirSync(out, { recursive: true });
      const policies: Record<string, string | null> = {
        "0-as-served": null,
        "1-sandbox": "default-src 'none'; sandbox; frame-ancestors 'none'",
        "2-sandbox-allow-scripts": "default-src 'none'; sandbox allow-scripts; frame-ancestors 'none'",
        "3-sandbox-allow-same-origin": "default-src 'none'; sandbox allow-same-origin; frame-ancestors 'none'",
        "4-sandbox-allow-scripts-same-origin": "default-src 'none'; sandbox allow-scripts allow-same-origin; frame-ancestors 'none'",
        "5-no-sandbox-default-none": "default-src 'none'; frame-ancestors 'none'",
        "6-no-sandbox-object-self": "default-src 'none'; object-src 'self'; frame-ancestors 'none'",
        "7-no-sandbox-object-plugin-style": "default-src 'none'; object-src 'self'; style-src 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'",
        "8-frame-ancestors-only": "frame-ancestors 'none'",
      };
      const seen: Record<string, unknown> = {};
      for (const channel of ["msedge", "chrome"]) {
        let browser;
        try {
          browser = await chromium.launch({ channel, headless: false });
        } catch {
          seen[channel] = "not installed";
          continue;
        }
        try {
          seen[channel + "-version"] = browser.version();
          for (const [name, policy] of Object.entries(policies)) {
            const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
            await context.addCookies(
              jar
                .header()
                .split("; ")
                .map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), url: app.origin })),
            );
            if (policy !== null)
              await context.route("**/api/files/**", async (route) => {
                const response = await route.fetch({ headers: { ...route.request().headers(), "sec-fetch-site": "same-origin" } });
                await route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": policy } });
              });
            const page = await context.newPage();
            await page.goto(`${app.origin}/${A.slug}`);
            const ours = new URL(page.url()).origin === app.origin;
            const [tab] = await Promise.all([
              context.waitForEvent("page"),
              page.evaluate((href) => {
                const link = document.createElement("a");
                link.href = href;
                link.target = "_blank";
                link.rel = "noopener";
                link.textContent = "Open";
                document.body.append(link);
                link.click();
              }, `/api/files/${pdfId}?shop=${A.slug}`),
            ]);
            await tab.waitForLoadState("load").catch(() => {});
            await tab.waitForTimeout(3000);
            const inside = await tab
              .evaluate(() => ({ type: document.contentType, embeds: document.querySelectorAll("embed").length, words: (document.body?.innerText ?? "").slice(0, 120) }))
              .catch(() => "could not look inside");
            await tab.screenshot({ path: join(out, `${channel}-${name}.png`) }).catch(() => {});
            seen[`${channel}-${name}`] = { fromOurPage: ours, tabPath: new URL(tab.url()).pathname, inside };
            await context.close();
          }
        } finally {
          await browser.close();
        }
      }
      writeFileSync(join(out, "look.json"), JSON.stringify(seen, null, 2));
    }, 600_000);
  });

  it("Disconnect sends nothing to Google and deletes the token", async () => {
    const before = drive().calls.length;
    const answer = await post("/api/storage/google/disconnect", { shop: A.slug }, jar);
    expect(answer.status, await answer.clone().text()).toBe(200);
    expect(await answer.json()).toEqual({ ok: true, changed: true });
    expect(drive().calls.length).toBe(before);
    const row = await connection(A.id);
    expect(row.state).toBe("disconnected");
    expect(row.token).toBeNull();
    expect((await post("/api/storage/google/disconnect", { shop: B.slug }, jar)).status).toBe(404);
  });

  it("nothing secret is in the server's output", () => {
    const text = output + app.output();
    for (const secret of [DB_SECRET, CLIENT_SECRET, TIMER_PASSWORD, FILES_ENV.FILES_KEYS.slice(3), ...Object.keys(drive().refreshTokens)])
      expect(text.includes(secret), "the output holds a secret").toBe(false);
    // Nor a run of the photo, as text of any kind.
    for (const run of [PHOTO.subarray(100, 124).toString("hex"), PHOTO.subarray(99, 135).toString("base64"), PRINT])
      expect(text.includes(run), "the output holds a photo").toBe(false);
  });

  it("the pretend Drive is in no file of the build's output", () => {
    if (process.env.MW_BUILT_SKIP_BUILD === "1") return;
    expect(pretendDriveInBuild(join(REPO, "apps", "platform", ".next"))).toEqual([]);
  });
});
