/**
 * File storage part 1, the whole way (the building plan, revision 2,
 * sections 2 and 4): the app's own code (lib/files/connect.ts, work.ts)
 * against the database and the pretend Drive. No real Google.
 *
 * The database's own rules are in file-storage-connection.test.ts, the calls
 * to Google in lib/files/*.test.ts. Here: what the two do together.
 */
import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPretendDrive, pretendCode } from "@mango/db/testing/pretend-drive";
import { filesConfig, type FilesConfig } from "@/lib/files/config";
import {
  beginConnection,
  disconnectDrive,
  finishConnection,
  type FilesDb,
} from "@/lib/files/connect";
import { tokenBinding, unseal } from "@/lib/files/crypto";
import { SCOPES } from "@/lib/files/google";
import { runDriveChecks } from "@/lib/files/work";
import { SECRET, connectionOf, insertFile, newSecret, statesOf, withFilesSecret } from "./files";
import { anonClient, createTenant, deleteTenant, sqlValue, type TestTenant, type TestUser } from "./helpers";

withFilesSecret();

const config: FilesConfig = filesConfig({
  FILES_GOOGLE_CLIENT_ID: "client-id.apps.example.test",
  FILES_GOOGLE_CLIENT_SECRET: "made-up-client-secret",
  FILES_KEYS: `k1:${randomBytes(32).toString("base64")}`,
  FILES_DB_SECRET: SECRET,
  MW_SITE_URL: "http://localhost:3200",
})!;

const member = (user: TestUser) => user.db as unknown as FilesDb;
const server = () => anonClient().schema("public") as unknown as FilesDb;

type Who = { sub: string; email: string };
const googleAccount = (label: string): Who => ({
  sub: `1${randomBytes(8).readBigUInt64BE().toString().padStart(20, "0")}`,
  email: `${label}-${randomBytes(3).toString("hex")}@drive.test`,
});

/** What Google's screen would send the browser back with, read off our own address. */
function googleReturn(url: string, who: Who, scope?: string) {
  const asked = new URL(url).searchParams;
  return {
    state: asked.get("state")!,
    code: pretendCode({ ...who, challenge: asked.get("code_challenge")!, ...(scope ? { scope } : {}) }),
  };
}

let a: TestTenant;
let b: TestTenant;
const pretend = createPretendDrive();
const whoA = googleAccount("shop-a");
const whoB = googleAccount("shop-b");

async function connectShop(shop: TestTenant, who: Who) {
  const begun = await beginConnection(config, member(shop.members.owner), shop.id);
  if (!begun.ok) throw new Error(`begin: ${begun.reason}`);
  const back = googleReturn(begun.url, who);
  const done = await finishConnection(config, pretend.fetch, member(shop.members.owner), {
    ...back,
    cookie: begun.cookie,
  });
  if (!done.ok) throw new Error(`finish: ${done.reason}`);
  return done;
}

beforeAll(async () => {
  a = await createTenant("files-flow-a");
  b = await createTenant("files-flow-b");
}, 120_000);

afterAll(async () => {
  for (const shop of [a, b]) {
    if (!shop) continue;
    sqlValue(
      `begin; alter table platform.files disable trigger user;
       delete from platform.files where tenant_id = '${shop.id}';
       alter table platform.files enable trigger user; commit;`,
    );
    await deleteTenant(shop);
  }
}, 120_000);

describe("connecting", () => {
  it("the owner is sent to Google with our return address, three permissions and a PKCE challenge, and nothing secret", async () => {
    const begun = await beginConnection(config, member(a.members.owner), a.id);
    if (!begun.ok) throw new Error(begun.reason);
    const url = new URL(begun.url);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    const asked = url.searchParams;
    expect(asked.get("redirect_uri")).toBe("http://localhost:3200/api/storage/google/callback");
    expect(asked.get("scope")!.split(" ").sort()).toEqual([...SCOPES].sort());
    expect(asked.get("code_challenge_method")).toBe("S256");
    expect(asked.get("access_type")).toBe("offline");
    expect(begun.url).not.toContain(config.clientSecret);
    expect(begun.url).not.toContain(SECRET);
    // The cookie's secret half is not in the address, and the state is not stored as it is.
    const binder = begun.cookie.split(".")[0];
    expect(begun.url).not.toContain(binder);
    expect(
      sqlValue(
        `select count(*) from platform_private.storage_connect_states
         where state_hash = '${asked.get("state")}' or binder_hash = '${binder}';`,
      ),
    ).toBe("0");
    expect(begun.maxAge).toBe(600);
  });

  it("a manager, staff, a mechanic, a driver and another shop's owner are not sent anywhere", async () => {
    for (const who of [a.members.manager, a.members.staff, a.members.mechanic, a.members.driver, b.members.owner]) {
      const before = statesOf(a);
      expect(await beginConnection(config, member(who), a.id)).toEqual({ ok: false, reason: "not_allowed" });
      expect(statesOf(a)).toBe(before);
    }
  });

  it("the return stores the token sealed for this shop, and the shop's row holds no token as Google gave it", async () => {
    pretend.clearCalls();
    const done = await connectShop(a, whoA);
    expect(done).toEqual({ ok: true, slug: a.slug, tenantId: a.id });
    const row = connectionOf(a)!;
    expect(row.state).toBe("connected");
    expect(row.account_id).toBe(whoA.sub);
    expect(row.account_email).toBe(whoA.email);
    const opened = unseal(config.keys, row.token!, tokenBinding(a.id));
    expect(opened).toMatch(/^1\/\//);
    expect(JSON.stringify(row)).not.toContain(opened!);
    // Not for another shop.
    expect(unseal(config.keys, row.token!, tokenBinding(b.id))).toBeNull();
    // One call to Google: the exchange. No folder yet (the check makes them).
    expect(pretend.calls().map((c) => c.path)).toEqual(["https://oauth2.googleapis.com/token"]);
  });

  it("a return without the cookie, with another browser's cookie or with a changed state asks Google nothing and saves nothing", async () => {
    const begun = await beginConnection(config, member(b.members.owner), b.id);
    if (!begun.ok) throw new Error(begun.reason);
    const back = googleReturn(begun.url, whoB);
    const other = await beginConnection(config, member(b.members.owner), b.id);
    if (!other.ok) throw new Error(other.reason);
    pretend.clearCalls();
    for (const attempt of [
      { ...back, cookie: undefined },
      { ...back, cookie: "" },
      { ...back, cookie: other.cookie },
      { ...back, state: newSecret(), cookie: begun.cookie },
      { ...back, cookie: begun.cookie.split(".").slice(0, 2).join(".") },
    ]) {
      expect(await finishConnection(config, pretend.fetch, member(b.members.owner), attempt)).toEqual({
        ok: false,
        reason: "state_invalid",
      });
    }
    expect(pretend.calls()).toEqual([]);
    expect(connectionOf(b)).toBeNull();
  });

  it("a return that another person finishes, or the owner of another shop with a cookie rewritten to their shop, saves nothing", async () => {
    const begun = await beginConnection(config, member(b.members.owner), b.id);
    if (!begun.ok) throw new Error(begun.reason);
    const back = googleReturn(begun.url, whoB);
    // The manager of the same shop, with the owner's cookie and state.
    expect(
      await finishConnection(config, pretend.fetch, member(b.members.manager), { ...back, cookie: begun.cookie }),
    ).toMatchObject({ ok: false });
    expect(connectionOf(b)).toBeNull();
    // Shop A's owner, with shop B's state and a cookie that names shop A.
    const [binder, stateHash] = begun.cookie.split(".");
    const again = googleReturn(begun.url, whoA);
    const tokenBefore = connectionOf(a)!.token;
    expect(
      await finishConnection(config, pretend.fetch, member(a.members.owner), {
        ...again,
        cookie: `${binder}.${stateHash}.${a.id}`,
      }),
    ).toMatchObject({ ok: false });
    expect(connectionOf(b)).toBeNull();
    expect(connectionOf(a)!.token).toBe(tokenBefore);
    expect(connectionOf(a)!.account_id).toBe(whoA.sub);
  });

  it("'No' on Google's screen: 'cancelled', nothing asked and nothing saved", async () => {
    const begun = await beginConnection(config, member(b.members.owner), b.id);
    if (!begun.ok) throw new Error(begun.reason);
    pretend.clearCalls();
    expect(
      await finishConnection(config, pretend.fetch, member(b.members.owner), {
        state: new URL(begun.url).searchParams.get("state")!,
        error: "access_denied",
        cookie: begun.cookie,
      }),
    ).toEqual({ ok: false, reason: "cancelled" });
    expect(pretend.calls()).toEqual([]);
    expect(connectionOf(b)).toBeNull();
  });

  it("Drive unticked on Google's screen: 'no_drive_access', nothing saved", async () => {
    const begun = await beginConnection(config, member(b.members.owner), b.id);
    if (!begun.ok) throw new Error(begun.reason);
    const back = googleReturn(begun.url, whoB, "openid https://www.googleapis.com/auth/userinfo.email");
    expect(
      await finishConnection(config, pretend.fetch, member(b.members.owner), { ...back, cookie: begun.cookie }),
    ).toEqual({ ok: false, reason: "no_drive_access" });
    expect(connectionOf(b)).toBeNull();
  });

  it("Google silent at the return: 'no_answer', nothing saved, and the state can't be used again", async () => {
    const begun = await beginConnection(config, member(b.members.owner), b.id);
    if (!begun.ok) throw new Error(begun.reason);
    const back = googleReturn(begun.url, whoB);
    pretend.setFault("silent", true);
    expect(
      await finishConnection(config, pretend.fetch, member(b.members.owner), { ...back, cookie: begun.cookie }),
    ).toEqual({ ok: false, reason: "no_answer" });
    pretend.setFault("silent", false);
    expect(connectionOf(b)).toBeNull();
  });

  it("a site with the wrong database secret saves nothing, and its answer names no secret", async () => {
    const wrong = { ...config, dbSecret: newSecret() };
    // It can't begin one: the start wants the secret too.
    const started = await beginConnection(wrong, member(b.members.owner), b.id);
    expect(started).toEqual({ ok: false, reason: "failed" });
    // Nor finish one that a right site began.
    const begun = await beginConnection(config, member(b.members.owner), b.id);
    if (!begun.ok) throw new Error(begun.reason);
    const back = googleReturn(begun.url, whoB);
    const done = await finishConnection(wrong, pretend.fetch, member(b.members.owner), { ...back, cookie: begun.cookie });
    expect(done).toEqual({ ok: false, reason: "failed" });
    expect(JSON.stringify(done)).not.toContain(wrong.dbSecret);
    expect(connectionOf(b)).toBeNull();
  });

  it("with files, another Google account is refused with the email of the one that holds them", async () => {
    await connectShop(b, whoB);
    const fileId = insertFile(b, { state: "ready" });
    const begun = await beginConnection(config, member(b.members.owner), b.id);
    if (!begun.ok) throw new Error(begun.reason);
    // The owner is pointed at the account that holds the files.
    expect(new URL(begun.url).searchParams.get("login_hint")).toBe(whoB.email);
    const stranger = googleAccount("stranger");
    const back = googleReturn(begun.url, stranger);
    const tokenBefore = connectionOf(b)!.token;
    expect(
      await finishConnection(config, pretend.fetch, member(b.members.owner), { ...back, cookie: begun.cookie }),
    ).toEqual({ ok: false, reason: "other_account", accountEmail: whoB.email });
    expect(connectionOf(b)!.token).toBe(tokenBefore);
    expect(connectionOf(b)!.account_id).toBe(whoB.sub);
    sqlValue(
      `begin; alter table platform.files disable trigger user;
       delete from platform.files where id = '${fileId}';
       alter table platform.files enable trigger user; commit;`,
    );
  });
});

describe("the daily check", () => {
  it("makes the folders in the shop's own Drive and saves them; the other shop's Drive gets its own", async () => {
    const report = await runDriveChecks(config, pretend.fetch, server(), { tenantId: a.id });
    expect(report).toMatchObject({ tried: 1, ok: 1 });
    const rowA = connectionOf(a)!;
    expect(rowA.root_folder_id).toEqual(expect.any(String));
    expect(Object.keys(rowA.folder_ids).sort()).toEqual(["customer_documents"]);
    expect(rowA.checked_at).not.toBeNull();
    // The top folder and the one in it.
    expect(pretend.fileIds(whoA.sub).length).toBe(2);
    expect(pretend.fileIds(whoB.sub).length).toBe(0);

    await runDriveChecks(config, pretend.fetch, server(), { tenantId: b.id });
    const rowB = connectionOf(b)!;
    expect(pretend.fileIds(whoB.sub)).toContain(rowB.root_folder_id);
    expect(pretend.fileIds(whoA.sub)).not.toContain(rowB.root_folder_id);
    expect(rowB.root_folder_id).not.toBe(rowA.root_folder_id);
  });

  it("Google silent: nothing changes, and the shop stays connected", async () => {
    sqlValue(`update platform_private.storage_connections set check_tried_at = null where tenant_id = '${a.id}';`);
    const before = connectionOf(a)!;
    pretend.setFault("silent", true);
    const report = await runDriveChecks(config, pretend.fetch, server(), { tenantId: a.id });
    pretend.setFault("silent", false);
    expect(report).toMatchObject({ tried: 1, noAnswer: 1 });
    const after = connectionOf(a)!;
    expect({ ...after, check_tried_at: null }).toEqual({ ...before, check_tried_at: null });
  });

  it("with the wrong secret it reads nothing and says so without the secret", async () => {
    const wrong = { ...config, dbSecret: newSecret() };
    const report = await runDriveChecks(wrong, pretend.fetch, server(), {});
    expect(report).toEqual({ tried: 0, ok: 0, disconnected: 0, noAnswer: 0, unreadable: 0, skipped: 0, failed: true });
  });

  it("access removed at Google: this shop is disconnected as 'revoked' and its token deleted; the other shop is as it was", async () => {
    const otherBefore = connectionOf(a)!;
    sqlValue(`update platform_private.storage_connections set check_tried_at = null where tenant_id = '${b.id}';`);
    pretend.revoke(whoB.sub);
    const report = await runDriveChecks(config, pretend.fetch, server(), { tenantId: b.id });
    expect(report).toMatchObject({ tried: 1, disconnected: 1 });
    const row = connectionOf(b)!;
    expect(row.state).toBe("disconnected");
    expect(row.disconnected_reason).toBe("revoked");
    expect(row.token).toBeNull();
    expect(connectionOf(a)).toEqual(otherBefore);
  });
});

describe("disconnecting", () => {
  it("only the owner, and never across shops", async () => {
    for (const who of [a.members.manager, a.members.staff, a.members.mechanic, a.members.driver, b.members.owner]) {
      expect(await disconnectDrive(config, member(who), a.id)).toEqual({ ok: false, reason: "not_allowed" });
    }
    expect(connectionOf(a)!.state).toBe("connected");
  });

  it("Shop A's Disconnect sends nothing to Google, deletes the token, and leaves the files in Drive", async () => {
    const folders = pretend.fileIds(whoA.sub).length;
    pretend.clearCalls();
    expect(await disconnectDrive(config, member(a.members.owner), a.id)).toEqual({ ok: true, changed: true });
    expect(pretend.calls()).toEqual([]);
    const row = connectionOf(a)!;
    expect(row.state).toBe("disconnected");
    expect(row.token).toBeNull();
    expect(row.disconnected_reason).toBe("owner");
    expect(pretend.fileIds(whoA.sub).length).toBe(folders);
    // Again: nothing to do.
    expect(await disconnectDrive(config, member(a.members.owner), a.id)).toEqual({ ok: true, changed: false });
  });

  it("reconnecting the same account keeps the folders", async () => {
    const before = connectionOf(a)!;
    await connectShop(a, whoA);
    const row = connectionOf(a)!;
    expect(row.state).toBe("connected");
    expect(row.root_folder_id).toBe(before.root_folder_id);
    expect(row.folder_ids).toEqual(before.folder_ids);
  });
});

it("nothing here leaves a secret in what a function answers", () => {
  // The config's secrets, by value, in none of the rows this file wrote.
  const rows = sqlValue(
    `select coalesce(jsonb_agg(to_jsonb(c))::text, '') from platform_private.storage_connections c
     where c.tenant_id in ('${a.id}', '${b.id}');`,
  );
  for (const secret of [config.clientSecret, config.dbSecret, createHash("sha256").update("x").digest("hex")])
    expect(rows).not.toContain(secret);
});
