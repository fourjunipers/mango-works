/** Postgres codes that mean "nothing was written, send it again". */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const db = (code: string) =>
  ({ rpc: async () => ({ data: null, error: { code } }) }) as never;

describe("busy, a lock or a deadlock", () => {
  it.each(["55P03", "57014", "40P01"])("%s is try again: nothing was written", async (code) => {
    const { makePaper } = await import("./papers-data");
    const { savePaperSettings, switchPapersOn } = await import("./papers-settings");
    expect(await makePaper(db(code), "t", "p")).toEqual({ ok: false, reason: "try_again" });
    expect(await savePaperSettings(db(code), "t", () => "")).toEqual({
      ok: false, errors: { form: "errors.tryAgain" },
    });
    const none: object = new Proxy({}, {
      get: (_, name) =>
        name === "then" ? (done: (r: unknown) => void) => done({ data: [], error: null }) : () => none,
    });
    const saved = { from: () => none };
    expect(await switchPapersOn(Object.assign(db(code) as object, saved) as never, "t", null)).toEqual({ ok: false, reason: "try_again" });
  });
});
