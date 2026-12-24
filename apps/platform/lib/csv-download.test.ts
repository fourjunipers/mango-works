/** The browser's side of the CSV: a file is saved only when it came whole. */
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../messages/en.json";
import th from "../messages/th.json";
import { fetchCsv } from "./csv-download";

const answer = (body: string, init: ResponseInit = {}, more: Record<string, string> = {}) =>
  vi.stubGlobal("fetch", async () =>
    new Response(body, {
      ...init,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="sales-2026-12-01-to-2026-12-23.csv"',
        "x-report-bytes": String(new TextEncoder().encode(body).length),
        "x-report-rows": "2",
        ...more,
      },
    }),
  );
afterEach(() => vi.unstubAllGlobals());

describe("the download", () => {
  it("a whole file, with its name and rows", async () => {
    answer("ยอดขาย\r\n1\r\n2\r\n");
    const got = await fetchCsv("/x");
    expect(got).toMatchObject({ kind: "ready", name: "sales-2026-12-01-to-2026-12-23.csv", rows: 2 });
  });
  it("cut off on the way, or without its size: no file", async () => {
    answer("a\r\n1", {}, { "x-report-bytes": "9" });
    expect(await fetchCsv("/x")).toEqual({ kind: "failed" });
    answer("a\r\n1", {}, { "x-report-bytes": "" });
    expect(await fetchCsv("/x")).toEqual({ kind: "failed" });
  });
  it("a page instead of a file is a sign-in", async () => {
    answer("<html>", {}, { "content-type": "text/html" });
    expect(await fetchCsv("/x")).toEqual({ kind: "signIn" });
  });
  it.each([
    [409, "changed"],
    [404, "not_allowed"],
    [503, "failed"],
    [400, "failed"],
    [500, "failed"],
  ])("%s is %s", async (status, kind) => {
    answer("{}", { status }, { "content-type": "application/json" });
    expect(await fetchCsv("/x")).toEqual({ kind });
  });
  it.each(["no answer", "an answer that stops half way"])("%s within a minute is said, and given up", async (which) => {
    vi.useFakeTimers();
    try {
      let given: AbortSignal | undefined;
      vi.stubGlobal("fetch", (_: string, init: RequestInit) => {
        given = init.signal ?? undefined;
        const never = new Promise<never>((_, no) => given?.addEventListener("abort", () => no(given?.reason)));
        if (which === "no answer") return never;
        const headers = new Headers({ "content-type": "text/csv" });
        return Promise.resolve({ status: 200, ok: true, headers, blob: () => never });
      });
      let got: unknown;
      void fetchCsv("/x").then((a) => (got = a));
      await vi.advanceTimersByTimeAsync(59_000);
      expect(got).toBeUndefined();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(got).toEqual({ kind: "noAnswer" });
      expect(given?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
  it("what trying again can't help says to choose a shorter period", () => {
    expect(en.Reports.csv.failed).toContain("Choose a shorter period");
    expect(en.Reports.csv.noAnswer).toContain("Choose a shorter period");
    expect(th.Reports.csv.failed).toContain("เลือกช่วงเวลาให้สั้นลง");
    expect(th.Reports.csv.noAnswer).toContain("เลือกช่วงเวลาให้สั้นลง");
  });
  it("no answer at all", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("offline");
    });
    expect(await fetchCsv("/x")).toEqual({ kind: "failed" });
  });
});
