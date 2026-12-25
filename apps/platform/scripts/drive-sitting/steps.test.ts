/**
 * The sitting's steps (scripts/drive-sitting/steps.ts) against the pretend
 * Drive: that each answers, and that nothing but yes or no, numbers and our
 * own words can leave them. The real answers come from Google, at the
 * sitting; the pretend Drive only stands in so the page works on the day.
 */
import { describe, expect, it } from "vitest";
import { accessToken, exchangeCode } from "@/lib/files/google";
import { codeFor, createPretendDrive, newVerifier, person, testConfig } from "@/tests/files-test-kit";
import {
  checksumEveryTime,
  cleanUp,
  codeUsedTwice,
  newSitting,
  oldFolderAndFile,
  oneRequest,
  safe,
  sendUnderDeletedId,
  timings,
  uploadIntoDeletedFolder,
} from "./steps";

async function connected() {
  const pretend = createPretendDrive();
  const who = person("sitting");
  const verifier = newVerifier();
  const got = await exchangeCode(testConfig(), pretend.fetch, { code: codeFor(who, verifier), verifier });
  if (!got.ok) throw new Error(got.reason);
  const sitting = newSitting(pretend.fetch);
  sitting.accessToken = got.accessToken;
  return { pretend, who, sitting, tokens: [got.accessToken, got.refreshToken] };
}

describe("safe()", () => {
  it("keeps yes and no, numbers, null and our own words, and hides every other text", () => {
    expect(
      safe({
        yes: true,
        no: false,
        ms: 12.6,
        none: null,
        answer: "conflict",
        token: "ya29.a0AbCdEfGhIjKlMnOp",
        id: "1AbCdEfGhIjKlMnOpQrStUvWxYz",
        email: "someone@example.com",
        list: ["a"],
        "Bad Key": true,
        not_a_number: Number.NaN,
      }),
    ).toEqual({
      yes: true,
      no: false,
      ms: 13,
      none: null,
      answer: "conflict",
      token: "hidden",
      id: "hidden",
      email: "hidden",
      list: "hidden",
      not_a_number: "hidden",
    });
  });
});

describe("the steps", () => {
  it("not connected: every step says so and asks Google nothing", async () => {
    const pretend = createPretendDrive();
    const sitting = newSitting(pretend.fetch);
    expect(await oneRequest(sitting)).toEqual({ connected: false });
    expect(await timings(sitting)).toEqual({ connected: false });
    expect(await cleanUp(sitting)).toEqual({ connected: false });
    expect(pretend.calls()).toEqual([]);
  });

  it("question 1: one request with id, folder and label; the second is refused with 409", async () => {
    const { sitting } = await connected();
    expect(await oneRequest(sitting)).toEqual({
      folder_made: true,
      id_reserved: true,
      first_send: "ok",
      first_status: 200,
      got_the_reserved_id: true,
      in_the_folder: true,
      label_kept: true,
      second_send: "conflict",
      second_status: 409,
      second_refused_with_409: true,
    });
  });

  it("question 6: is a send under an id that was deleted accepted? Both answers, and nothing is left behind", async () => {
    const { pretend, who, sitting } = await connected();
    expect(await sendUnderDeletedId(sitting)).toEqual({ connected: true, needs_question_1: true });
    await oneRequest(sitting);
    const before = pretend.fileIds(who.sub).length;
    expect(await sendUnderDeletedId(sitting)).toEqual({
      first_send: "ok",
      removed: "ok",
      second_send: "refused",
      second_status: 400,
      drive_accepts_a_deleted_id: false,
      left_behind: false,
    });
    pretend.setFault("acceptDeletedIds", true);
    expect(await sendUnderDeletedId(sitting)).toEqual({
      first_send: "ok",
      removed: "ok",
      second_send: "ok",
      second_status: 200,
      drive_accepts_a_deleted_id: true,
      left_behind: false,
    });
    expect(pretend.fileIds(who.sub).length).toBe(before);
  });

  it("question 5 gives numbers, and the end removes everything the sitting made", async () => {
    const { pretend, who, sitting, tokens } = await connected();
    await oneRequest(sitting);
    const times = await timings(sitting, [10_000], 2);
    expect(times.failed_10kb).toBe(0);
    expect(times.upload_ms_10kb).toEqual(expect.any(Number));
    expect(times.view_ms_10kb).toEqual(expect.any(Number));
    expect(pretend.fileIds(who.sub).length).toBe(4);
    const end = await cleanUp(sitting);
    expect(end).toMatchObject({ removed: 4, failed: 0, removed_file_then_reads: "not_found", removed_file_status: 404 });
    expect(pretend.fileIds(who.sub)).toEqual([]);
    // No answer of any step holds a token or an id.
    const said = JSON.stringify([times, end]);
    for (const secret of tokens) expect(said).not.toContain(secret);
  });
});

// The questions the review of 24 Dec 2026 added (point 8).
describe("the review's questions", () => {
  it("not connected, or before question 1: each says so and asks Google nothing", async () => {
    const pretend = createPretendDrive();
    const blank = newSitting(pretend.fetch);
    for (const step of [() => oldFolderAndFile(blank, true), () => checksumEveryTime(blank), () => uploadIntoDeletedFolder(blank)])
      expect(await step()).toEqual({ connected: false });
    expect(pretend.calls()).toEqual([]);
    const { sitting } = await connected();
    expect(await oldFolderAndFile(sitting, true)).toEqual({ connected: true, needs_question_1: true });
    expect(await checksumEveryTime(sitting)).toEqual({ connected: true, needs_question_1: true });
  });

  it("3c: after access was removed and given again, do the old top folder and an old file answer 200 or 404? Both answers", async () => {
    const { pretend, who, sitting } = await connected();
    await oneRequest(sitting);
    expect(await oldFolderAndFile(sitting, true)).toEqual({
      same_account: true,
      old_top_folder: "ok",
      old_top_folder_status: 200,
      old_top_folder_answers_200: true,
      old_file: "ok",
      old_file_status: 200,
      old_file_answers_200: true,
    });
    // Google forgets what the app made before.
    pretend.forget(who.sub);
    expect(await oldFolderAndFile(sitting, true)).toEqual({
      same_account: true,
      old_top_folder: "not_found",
      old_top_folder_status: 404,
      old_top_folder_answers_200: false,
      old_file: "not_found",
      old_file_status: 404,
      old_file_answers_200: false,
    });
  });

  it("7: is the checksum in the upload's own answer every time? Ten small uploads, counted", async () => {
    const { pretend, sitting } = await connected();
    await oneRequest(sitting);
    expect(await checksumEveryTime(sitting)).toEqual({
      uploads: 10,
      sent: 10,
      checksum_in_answer: 10,
      checksum_right: 10,
      size_in_answer: 10,
      every_time: true,
    });
    pretend.setFault("noChecksum", 3);
    expect(await checksumEveryTime(sitting)).toEqual({
      uploads: 10,
      sent: 10,
      checksum_in_answer: 7,
      checksum_right: 7,
      size_in_answer: 10,
      every_time: false,
    });
  });

  it("8: what does an upload into a deleted folder answer? Nothing is left behind", async () => {
    const { pretend, who, sitting } = await connected();
    const before = pretend.fileIds(who.sub).length;
    expect(await uploadIntoDeletedFolder(sitting)).toEqual({
      folder_made: true,
      folder_deleted: "ok",
      upload: "not_found",
      upload_status: 404,
      a_file_was_made: false,
      left_behind: false,
    });
    expect(pretend.fileIds(who.sub).length).toBe(before);
  });

  it("9: does a code used twice kill the first token? Both answers, and no token in what is said", async () => {
    const pretend = createPretendDrive();
    const who = person("sitting-twice");
    const config = testConfig();
    const run = async (fetcher: typeof fetch) => {
      const sitting = newSitting(fetcher);
      const verifier = newVerifier();
      const code = codeFor(who, verifier);
      return codeUsedTwice(
        sitting,
        () => exchangeCode(config, sitting.fetch, { code, verifier }),
        (token) => accessToken(config, sitting.fetch, token),
      );
    };
    // The pretend Google takes a code twice and leaves the first token alone.
    const mild = await run(pretend.fetch);
    expect(mild.result).toEqual({
      first_exchange: "ok",
      second_exchange: "ok",
      second_status: 200,
      first_access_token_works_after: true,
      first_access_status: 200,
      first_refresh_token_works_after: true,
      refresh_status: 200,
      a_code_used_twice_kills_the_first_token: false,
    });
    expect(mild.first).not.toBeNull();

    // A Google that refuses the second use and takes the first tokens back.
    let exchanges = 0;
    const strict: typeof fetch = async (input, init) => {
      const body = typeof init?.body === "string" ? init.body : init?.body instanceof URLSearchParams ? init.body.toString() : "";
      if (String(input).includes("/token") && body.includes("authorization_code") && (exchanges += 1) === 2) {
        pretend.revoke(who.sub);
        return Response.json({ error: "invalid_grant", error_description: "Bad Request" }, { status: 400 });
      }
      return pretend.fetch(input, init);
    };
    const hard = await run(strict);
    expect(hard.result).toEqual({
      first_exchange: "ok",
      second_exchange: "refused",
      second_status: 400,
      first_access_token_works_after: false,
      first_access_status: 401,
      first_refresh_token_works_after: false,
      refresh_status: 400,
      a_code_used_twice_kills_the_first_token: true,
    });
    const said = JSON.stringify([mild.result, hard.result]);
    for (const secret of [mild.first!.accessToken, mild.first!.refreshToken, who.sub, who.email]) expect(said).not.toContain(secret);
  });
});
