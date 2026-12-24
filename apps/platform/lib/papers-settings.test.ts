/**
 * Saving Settings › Papers from a page that was opened earlier. NOT the
 * database, which tests/db/papers-screens.test.ts asks.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { savePaperSettings } = await import("./papers-settings");

let saved: { updated_at: string } | null;
let sent: unknown[];
let broken: boolean;
const db = {
  from: () => {
    const read = {
      select: () => read,
      eq: () => read,
      limit: () => read,
      then: (done: (a: unknown) => unknown) =>
        Promise.resolve(
          broken ? { data: null, error: { code: "XX000" } } : { data: saved ? [saved] : [], error: null },
        ).then(done),
    };
    return read;
  },
  rpc: async (_: string, args: unknown) => {
    sent.push(args);
    saved = { updated_at: "v-after" };
    return { data: { ok: true }, error: null };
  },
} as never;
const boxes = (more: Record<string, string>) => {
  const all: Record<string, string> = { legal_name: "A Co., Ltd.", address: "1 Road", tax_id: "1", branch: "head_office", ...more };
  return (box: string) => all[box] ?? "";
};
const save = (version?: string) => savePaperSettings(db, "t", boxes(version === undefined ? {} : { version }));
const changed = { ok: false, errors: { form: "errors.changed" } };

beforeEach(() => {
  sent = [];
  broken = false;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("an old page never overwrites newer details", () => {
  it("nothing is saved when the details are not those the form was opened with", async () => {
    saved = { updated_at: "v2" };
    expect(await save("v1")).toEqual(changed);
    // Opened before anything was saved, or a page that sends no version.
    expect(await save("")).toEqual(changed);
    expect(await save()).toEqual(changed);
    expect(sent).toEqual([]);
  });

  it("saves over the version it was opened with, and answers with the new one", async () => {
    saved = { updated_at: "v2" };
    expect(await save("v2")).toEqual({ ok: true, version: "v-after" });
    expect(sent).toHaveLength(1);
  });

  it("a shop's first save has no version yet", async () => {
    saved = null;
    expect(await save("")).toEqual({ ok: true, version: "v-after" });
  });

  it("can't be looked up: nothing is saved", async () => {
    saved = { updated_at: "v2" };
    broken = true;
    expect(await save("v2")).toEqual({ ok: false, errors: { form: "errors.saveFailed" } });
    expect(sent).toEqual([]);
  });
});
