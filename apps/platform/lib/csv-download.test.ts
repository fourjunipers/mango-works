/** The browser's side of the CSV: a file is saved only when it came whole. */
import { afterEach, describe, expect, it, vi } from "vitest";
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
  it("no answer at all", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("offline");
    });
    expect(await fetchCsv("/x")).toEqual({ kind: "failed" });
  });
});
