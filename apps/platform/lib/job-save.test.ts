/** The job functions' answers (fleet care 6), as the screen gets them. */
import { describe, expect, it, vi } from "vitest";
import { sendJob, type JobDb } from "./job-save";

const db = (...answers: { data?: unknown; error?: unknown }[]) => {
  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    void fn;
    void args;
    const next = answers.shift()!;
    return { data: next.data ?? null, error: (next.error ?? null) as never };
  });
  return { rpc, client: { rpc } as unknown as JobDb };
};
const question = {
  ok: false,
  reason: "lower_reading",
  current: 100.5,
  current_at: "2035-03-01T03:04:05.123456+00:00",
  current_from_void: false,
  earlier: { km: 90, at: "2035-02-01T03:04:05+00:00" },
  later: null,
  answers: ["odometer_wrong"],
};

describe("an answer", () => {
  it("saved; the same call again is saved too, never an error", async () => {
    const { client } = db({ data: { ok: true, repeat: false } }, { data: { ok: true, repeat: true } });
    expect(await sendJob(client, "log_job", "t", {}, "km")).toEqual({ ok: true });
    expect(await sendJob(client, "log_job", "t", {}, "km")).toEqual({ ok: true });
  });
  it("a question keeps its readings and only the answers that are open", async () => {
    const { client } = db({ data: question });
    expect(await sendJob(client, "log_job", "t", { odometer_km: 50 }, "km")).toEqual({
      ok: false,
      reason: "lower_reading",
      question: {
        current: 100.5,
        fromVoid: false,
        earlier: question.earlier,
        later: null,
        answers: ["odometer_wrong"],
      },
    });
  });
  it("a hold's refusal names what is in the way", async () => {
    const conflict = { kind: "booking", order_id: null, order_number: 12, from: "a", until: "b", out: false, job_id: null };
    const { client } = db(
      { data: { ok: false, reason: "unit_taken", conflict, free_until: "a" } },
      { data: { ok: false, reason: "hold_until_past", earliest: "c" } },
    );
    expect(await sendJob(client, "open_job", "t", {}, "km")).toEqual({
      ok: false,
      reason: "unit_taken",
      conflict: { kind: "booking", orderId: null, orderNumber: 12, from: "a", until: "b", out: false },
      freeUntil: "a",
    });
    expect(await sendJob(client, "open_job", "t", {}, "km")).toEqual({
      ok: false,
      reason: "hold_until_past",
      earliest: "c",
    });
  });
  it("raised: our own reasons, a wait that ran out, and a call that makes no sense", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const raised = async (code: string, message: string) => {
      const answer = await sendJob(db({ error: { code, message } }).client, "log_job", "t", {}, "km");
      return answer.ok ? "ok" : answer.reason;
    };
    expect(await raised("P0001", "task_archived")).toBe("task_archived");
    expect(await raised("P0001", "job_not_found")).toBe("job_not_found");
    expect(await raised("22023", "invalid_request")).toBe("invalid");
    expect(await raised("55P03", "x")).toBe("try_again");
    expect(await raised("XX000", "x")).toBe("failed");
  });
  it("a reason this screen doesn't know is a plain failure, not a blank message", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = db({ data: { ok: false, reason: "something_new" } });
    expect(await sendJob(client, "log_job", "t", {}, "km")).toEqual({ ok: false, reason: "failed" });
  });
});

describe("miles", () => {
  it("the very reading on show is meant, though it converts a hair below", async () => {
    const { rpc, client } = db({ data: question }, { data: { ok: true } });
    // 100.5 km is shown as 62.4 mi, which converts back to 100.4 km.
    expect(
      await sendJob(client, "log_job", "t", { odometer_km: 100.4 }, "mi"),
    ).toEqual({ ok: true });
    expect(rpc.mock.calls[1]![1]).toMatchObject({ p_job: { odometer_km: 100.5 } });
  });
  it("a reading that shows as another number is asked about", async () => {
    const { rpc, client } = db({ data: question });
    expect(
      await sendJob(client, "log_job", "t", { odometer_km: 99 }, "mi"),
    ).toMatchObject({ reason: "lower_reading" });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});
