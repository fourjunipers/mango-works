/**
 * One send has ONE time limit, for everything in it: Google, the database,
 * the check of the connection and a second round. The single limits added up
 * to 44 seconds, and with two sends and a check to about 95, while the host
 * cuts a page's request much sooner. When the time is up, a photo whose row
 * was written stays "being checked", and the answer says so (checking).
 *
 * No database and no Drive here: made-up ones that are slow or never answer.
 */
import { describe, expect, it } from "vitest";
import { seal, tokenBinding } from "@/lib/files/crypto";
import type { FilesDb } from "@/lib/files/connect";
import { SEND_BUDGET_MS, sendFile } from "@/lib/files/upload";
import { testConfig } from "./files-test-kit";

const config = testConfig();
const TENANT = "11111111-1111-4111-8111-111111111111";
const RECORD = "22222222-2222-4222-8222-222222222222";
const FILE = "33333333-3333-4333-8333-333333333333";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xda, 0, 2, 1, 2, 3, 4]);

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const never = () => new Promise<never>(() => undefined);
/** Silent like a line that went dead: only the caller's own signal ends it. */
const silent = (signal?: AbortSignal | null) =>
  new Promise<Response>((_done, fail) => signal?.addEventListener("abort", () => fail(signal.reason), { once: true }));

const started = (more: object = {}) => ({
  ok: true, file_id: FILE, state: "uploading", drive_file_id: null, folder_id: "folder", root_folder_id: "root",
  token: seal(config.keys, "refresh-token", tokenBinding(TENANT)), ...more,
});
type Answers = Record<string, (args: Record<string, unknown>) => unknown>;
const asked: string[] = [];
const db = (answers: Answers): FilesDb => ({
  rpc: async (fn, args) => {
    asked.push(fn);
    if (!answers[fn]) throw new Error(`not expected: ${fn}`);
    return { data: await answers[fn](args), error: null };
  },
});
const noted: Answers = { set_drive_id: () => ({ ok: true, drive_file_id: "drive-1" }) };

/** "Google": a token and an id at once; what a send gets is the test's to say. */
const google = (send: (signal?: AbortSignal | null) => Promise<Response>): typeof fetch => async (input, init) => {
  const url = String(input);
  if (url.includes("oauth2")) return Response.json({ access_token: "access" });
  if (url.includes("generateIds")) return Response.json({ ids: ["drive-1"] });
  if (url.includes("/upload/")) return send(init?.signal);
  // The file's folder and the top folder: there, and not in the bin.
  const folder = /\/files\/(folder|root)\?/.exec(url)?.[1];
  if (folder) return Response.json({ id: folder, trashed: false });
  return silent(init?.signal);
};

async function timed(fetcher: typeof fetch, member: Answers, server: Answers, budget: number) {
  asked.length = 0;
  const from = Date.now();
  const sent = await sendFile(
    config, fetcher, db(member), db(server),
    { tenantId: TENANT, recordKind: "customer", recordId: RECORD, fileType: "passport", bytes: JPEG, fingerprint: "a".repeat(64) },
    { until: from + budget },
  );
  return { sent, took: Date.now() - from };
}
const checking = { ok: false, reason: "no_answer", fileId: FILE, checking: true };

describe("one deadline for a whole send", () => {
  it("it is about 20 seconds, like the hourly run's", () => {
    expect(SEND_BUDGET_MS).toBe(20_000);
  });

  it("Google falls silent in the send itself: it ends with the deadline, 'being checked'", async () => {
    const { sent, took } = await timed(google(silent), { start_upload: () => started() }, noted, 400);
    expect(sent).toEqual(checking);
    expect(took).toBeGreaterThanOrEqual(350);
    expect(took).toBeLessThan(1_500);
  }, 30_000);

  it("the database falls silent at the finish: the same", async () => {
    const whole = async () => {
      const { createHash } = await import("node:crypto");
      return Response.json({
        id: "drive-1", size: String(JPEG.length), sha256Checksum: createHash("sha256").update(JPEG).digest("hex"),
        parents: ["folder"], trashed: false, mimeType: "image/jpeg",
      });
    };
    const { sent, took } = await timed(google(whole), { start_upload: () => started() }, { ...noted, finish_upload: never }, 400);
    expect(sent).toEqual(checking);
    expect(took).toBeLessThan(1_500);
  }, 5_000);

  it("the database falls silent when the reserved id is noted: 'being checked' too, never 'failed'", async () => {
    const { sent, took } = await timed(google(silent), { start_upload: () => started() }, { set_drive_id: never }, 400);
    expect(sent).toEqual(checking);
    expect(took).toBeLessThan(1_500);
  }, 5_000);

  it("a second round is inside it: our folder is gone, and the check takes the rest of the time", async () => {
    const gone = async () => Response.json({}, { status: 404 });
    const { sent, took } = await timed(google(gone), { start_upload: () => started() }, { ...noted, next_drive_check: never }, 500);
    expect(sent).toEqual(checking);
    expect(took).toBeLessThan(1_600);
    // No second round is begun after the deadline.
    expect(asked.filter((fn) => fn === "start_upload")).toHaveLength(1);
  }, 5_000);

  it("the time is up while the second round begins: the first round's row is still said to be 'being checked'", async () => {
    let round = 0;
    const gone = async () => Response.json({}, { status: 404 });
    const { sent, took } = await timed(
      google(gone),
      { start_upload: () => ((round += 1) === 1 ? started() : never()) },
      { ...noted, next_drive_check: () => ({ ok: true, connection: null }) },
      400,
    );
    expect(sent).toEqual(checking);
    expect(round).toBe(2);
    expect(took).toBeLessThan(1_500);
  }, 5_000);

  it("a slow send that ends in time is not touched", async () => {
    const slow = async () => {
      await wait(150);
      return Response.json({ error: { errors: [{ reason: "storageQuotaExceeded" }] } }, { status: 403 });
    };
    const { sent } = await timed(google(slow), { start_upload: () => started() }, noted, 5_000);
    expect(sent).toEqual({ ok: false, reason: "drive_full", fileId: FILE });
  });

  it("a photo that is there already, and Drive is silent about it: not 'being checked', for its row is ready", async () => {
    const { sent } = await timed(google(silent), { start_upload: () => started({ state: "ready", drive_file_id: "drive-1" }) }, {}, 300);
    expect(sent).toEqual({ ok: false, reason: "no_answer", fileId: FILE });
  }, 30_000);
});
