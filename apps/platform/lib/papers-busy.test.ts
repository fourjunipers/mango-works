/** Postgres codes that mean "nothing was written, send it again". */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const db = (code: string) =>
  ({ from: () => none, rpc: async () => ({ data: null, error: { code } }) }) as never;
/** A read that finds nothing. */
const none: object = new Proxy({}, {
  get: (_, name) =>
    name === "then" ? (done: (r: unknown) => void) => done({ data: [], error: null }) : () => none,
});

describe("busy, a lock or a deadlock", () => {
  it.each(["55P03", "57014", "40P01"])("%s is try again: nothing was written", async (code) => {
    const { makePaper } = await import("./papers-data");
    const { savePaperSettings, switchPapersOn } = await import("./papers-settings");
    expect(await makePaper(db(code), "t", "p")).toEqual({ ok: false, reason: "try_again" });
    expect(await savePaperSettings(db(code), "t", () => "")).toEqual({
      ok: false, errors: { form: "errors.tryAgain" },
    });
    expect(await switchPapersOn(db(code), "t", null)).toEqual({ ok: false, reason: "try_again" });
  });
});
