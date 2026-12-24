/**
 * The daily check of one connection (lib/files/drive-check.ts), against the
 * pretend Drive: what it reports for drive_checked() to save. The database's
 * side of it is in tests/db/file-storage-connection.test.ts.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseKeys, seal, tokenBinding, unseal } from "./crypto";
import { checkConnection, FOLDER_KINDS, type DueConnection } from "./drive-check";
import { exchangeCode } from "./google";
import { codeFor, createPretendDrive, newVerifier, person, testConfig } from "@/tests/files-test-kit";

const config = testConfig();

async function due(pretend = createPretendDrive(), who = person("owner")) {
  const verifier = newVerifier();
  const got = await exchangeCode(config, pretend.fetch, { code: codeFor(who, verifier), verifier });
  if (!got.ok) throw new Error(got.reason);
  const tenantId = randomUUID();
  const connection: DueConnection = {
    tenant_id: tenantId,
    token: seal(config.keys, got.refreshToken, tokenBinding(tenantId)),
    account_id: who.sub,
    root_folder_id: null,
    folder_ids: {},
  };
  return { pretend, who, connection, refreshToken: got.refreshToken };
}

describe("checkConnection()", () => {
  it("a new connection: makes the top folder and one folder per kind, and reports them", async () => {
    const { pretend, who, connection } = await due();
    const report = await checkConnection(config, pretend.fetch, connection);
    expect(report).toEqual({
      outcome: "ok",
      rootFolderId: expect.any(String),
      folderIds: {
        customer_documents: expect.any(String),
        vehicle_receipts: expect.any(String),
        rental_photos: expect.any(String),
      },
      full: false,
    });
    if (report.outcome !== "ok") return;
    expect(FOLDER_KINDS).toEqual(["customer_documents", "vehicle_receipts", "rental_photos"]);
    expect(pretend.fileIds(who.sub).length).toBe(4);
    expect(pretend.file(report.rootFolderId!)!.parents).toEqual([]);
    for (const id of Object.values(report.folderIds!)) expect(pretend.file(id)!.parents).toEqual([report.rootFolderId]);
    expect(pretend.file(report.folderIds!.customer_documents)!.name).toBe("Customer documents");
  });

  it("folders that are there: nothing new is made and nothing to save", async () => {
    const { pretend, who, connection } = await due();
    const first = await checkConnection(config, pretend.fetch, connection);
    if (first.outcome !== "ok") throw new Error("setup");
    const again = await checkConnection(config, pretend.fetch, {
      ...connection,
      root_folder_id: first.rootFolderId!,
      folder_ids: first.folderIds!,
    });
    expect(again).toEqual({ outcome: "ok", full: false });
    expect(pretend.fileIds(who.sub).length).toBe(4);
  });

  it("a folder in the bin, or deleted: a new one is made, and the others stay", async () => {
    const { pretend, connection } = await due();
    const first = await checkConnection(config, pretend.fetch, connection);
    if (first.outcome !== "ok") throw new Error("setup");
    const known = { ...connection, root_folder_id: first.rootFolderId!, folder_ids: first.folderIds! };
    pretend.bin(first.folderIds!.customer_documents);
    pretend.loseFile(first.folderIds!.rental_photos);
    const second = await checkConnection(config, pretend.fetch, known);
    expect(second).toMatchObject({ outcome: "ok", rootFolderId: first.rootFolderId });
    if (second.outcome !== "ok") return;
    expect(second.folderIds!.vehicle_receipts).toBe(first.folderIds!.vehicle_receipts);
    expect(second.folderIds!.customer_documents).not.toBe(first.folderIds!.customer_documents);
    expect(second.folderIds!.rental_photos).not.toBe(first.folderIds!.rental_photos);
  });

  it("the top folder in the bin: a new top folder and new folders in it", async () => {
    const { pretend, connection } = await due();
    const first = await checkConnection(config, pretend.fetch, connection);
    if (first.outcome !== "ok") throw new Error("setup");
    pretend.bin(first.rootFolderId!);
    const second = await checkConnection(config, pretend.fetch, {
      ...connection,
      root_folder_id: first.rootFolderId!,
      folder_ids: first.folderIds!,
    });
    if (second.outcome !== "ok") throw new Error(second.outcome);
    expect(second.rootFolderId).not.toBe(first.rootFolderId);
    for (const kind of FOLDER_KINDS) expect(second.folderIds![kind]).not.toBe(first.folderIds![kind]);
  });

  it("access removed at Google: 'disconnected, revoked'; blocked by an admin: 'disconnected, blocked_by_admin'", async () => {
    const { pretend, who, connection } = await due();
    pretend.block(who.sub);
    expect(await checkConnection(config, pretend.fetch, connection)).toEqual({ outcome: "disconnected", reason: "blocked_by_admin" });
    pretend.block(who.sub, false);
    pretend.revoke(who.sub);
    expect(await checkConnection(config, pretend.fetch, connection)).toEqual({ outcome: "disconnected", reason: "revoked" });
  });

  it("Google silent, at any step: 'no_answer', and nothing is reported as disconnected", async () => {
    const { pretend, connection } = await due();
    pretend.setFault("silent", true);
    expect(await checkConnection(config, pretend.fetch, connection)).toEqual({ outcome: "no_answer" });
    pretend.setFault("silent", false);
    // The refresh answers, Drive does not.
    let calls = 0;
    const half: typeof fetch = (input, init) => {
      calls += 1;
      if (calls > 1) throw new TypeError("fetch failed");
      return pretend.fetch(input, init);
    };
    expect(await checkConnection(config, half, connection)).toEqual({ outcome: "no_answer" });
  });

  it("a full Drive is noted", async () => {
    const { pretend, who, connection } = await due();
    const first = await checkConnection(config, pretend.fetch, connection);
    if (first.outcome !== "ok") throw new Error("setup");
    pretend.fill(who.sub);
    expect(
      await checkConnection(config, pretend.fetch, { ...connection, root_folder_id: first.rootFolderId!, folder_ids: first.folderIds! }),
    ).toEqual({ outcome: "ok", full: true });
  });

  it("a new token from Google, or a new key in FILES_KEYS: the token is locked again with the newest key, for the same shop", async () => {
    const { pretend, connection, refreshToken } = await due();
    pretend.setFault("rotateRefresh", 1);
    const rotated = await checkConnection(config, pretend.fetch, connection);
    if (rotated.outcome !== "ok") throw new Error("setup");
    const fromGoogle = unseal(config.keys, rotated.newToken!, tokenBinding(connection.tenant_id));
    expect(fromGoogle).toMatch(/^1\/\//);
    expect(fromGoogle).not.toBe(refreshToken);

    const newer = { ...config, keys: [...parseKeys(`k2:${Buffer.alloc(32, 7).toString("base64")}`)!, ...config.keys] };
    const current = { ...connection, token: rotated.newToken! };
    const rekeyed = await checkConnection(newer, pretend.fetch, current);
    if (rekeyed.outcome !== "ok") throw new Error("setup");
    expect(rekeyed.newToken!.startsWith("v1.k2.")).toBe(true);
    expect(unseal(newer.keys, rekeyed.newToken!, tokenBinding(connection.tenant_id))).toBe(fromGoogle);
    // With the newest key already: nothing to lock again.
    const settled = await checkConnection(newer, pretend.fetch, { ...current, token: rekeyed.newToken! });
    expect(settled.outcome === "ok" && settled.newToken).toBeUndefined();
  });

  it("a token that can't be read with our keys (another shop's row, a lost key): 'unreadable', and Google is not asked", async () => {
    const { pretend, connection } = await due();
    pretend.clearCalls();
    const other = { ...connection, tenant_id: randomUUID() };
    expect(await checkConnection(config, pretend.fetch, other)).toEqual({ outcome: "unreadable" });
    expect(pretend.calls()).toEqual([]);
  });
});

// The second look (24 Dec 2026), cure 4: an answer about a folder that leaves
// out its type or the folder it lies in is no answer. Nothing is made anew.
describe("checkConnection(): Drive leaves a folder's type or its parents out of its answer", () => {
  it.each(["mimeType", "parents"] as const)("no %s: no answer, and no new folder", async (field) => {
    const { pretend, who, connection } = await due();
    const first = await checkConnection(config, pretend.fetch, connection);
    if (first.outcome !== "ok") throw new Error("setup");
    const known = { ...connection, root_folder_id: first.rootFolderId!, folder_ids: first.folderIds! };
    const leavingOut: typeof fetch = async (input, init) => {
      const answer = await pretend.fetch(input, init);
      if ((init?.method ?? "GET") !== "GET" || !String(input).includes("/drive/v3/files/") || !answer.ok) return answer;
      const body = (await answer.json()) as Record<string, unknown>;
      delete body[field];
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    };
    expect(await checkConnection(config, leavingOut, known)).toEqual({ outcome: "no_answer" });
    expect(pretend.fileIds(who.sub).length).toBe(4);
  });
});
