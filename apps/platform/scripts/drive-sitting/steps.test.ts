/**
 * The sitting's steps (scripts/drive-sitting/steps.ts) against the pretend
 * Drive: that each answers, and that nothing but yes or no, numbers and our
 * own words can leave them. The real answers come from Google, at the
 * sitting; the pretend Drive only stands in so the page works on the day.
 */
import { describe, expect, it } from "vitest";
import { exchangeCode } from "@/lib/files/google";
import { codeFor, createPretendDrive, newVerifier, person, testConfig } from "@/tests/files-test-kit";
import { cleanUp, newSitting, oneRequest, safe, sendUnderDeletedId, timings } from "./steps";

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
