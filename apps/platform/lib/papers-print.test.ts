/**
 * COPY on a second print. NOT the database: its answers are made up from
 * the list of functions of papers part 1.3.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const drawn = vi.hoisted(() => [] as { copy: boolean; paper: { status?: string } }[]);
vi.mock("./papers/draw", () => ({
  drawPaper: async (paper: { status?: string }, o: { copy: boolean }) => (
    drawn.push({ copy: o.copy, paper }), new Uint8Array()
  ),
}));
const fits = vi.hoisted(() => ({ yes: true }));
vi.mock("./papers/check", () => ({
  parsePaper: () => {
    if (!fits.yes) throw new Error("content");
  },
}));
const { paperPdf } = await import("./papers-pdf");

const ID = "11111111-1111-4111-8111-111111111111";
let asked: [string, Record<string, unknown>][];
let status: string[];
const db = (print: { data?: unknown; error?: { code?: string } }) =>
  ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      asked.push([fn, args]);
      if (fn === "document_view")
        return { data: { ok: true, paper: { number: "TI-1", status: status.shift() ?? "issued" } }, error: null };
      return { data: print.data ?? null, error: print.error ?? null };
    },
  }) as never;
const prints = () => asked.filter(([fn]) => fn === "mark_printed");

beforeEach(() => {
  asked = [];
  status = [];
  drawn.length = 0;
  fits.yes = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("printing a paper", () => {
  it("the original first, then COPY, as the database says", async () => {
    await paperPdf(db({ data: { ok: true, print: "original" } }), "t", ID, { print: true });
    await paperPdf(db({ data: { ok: true, print: "copy" } }), "t", ID, { print: true });
    expect(drawn.map((d) => d.copy)).toEqual([false, true]);
    expect(prints()[0]![1]).toEqual({ p_tenant_id: "t", p_document_id: ID, p_original_again: false });
  });

  it("looking at it is no print, and always says COPY: nobody prints a second original from there", async () => {
    await paperPdf(db({}), "t", ID);
    expect(prints()).toEqual([]);
    expect(drawn.map((d) => d.copy)).toEqual([true]);
  });

  it("the original again is asked for as that", async () => {
    await paperPdf(db({ data: { ok: true, print: "original" } }), "t", ID, { print: true, originalAgain: true });
    expect(prints()[0]![1].p_original_again).toBe(true);
  });

  it("canceled since it was read: read again, so that it says so", async () => {
    status = ["issued", "canceled"];
    await paperPdf(db({ data: { ok: true, print: "canceled" } }), "t", ID, { print: true });
    expect(drawn).toEqual([{ copy: false, paper: { number: "TI-1", status: "canceled" } }]);
  });

  it("before part 1.3 is in, it prints as before", async () => {
    const answer = await paperPdf(db({ error: { code: "PGRST202" } }), "t", ID, { print: true });
    expect(answer.kind).toBe("ready");
    expect(drawn[0]!.copy).toBe(false);
  });

  it("no paper on a guess: any other failure prints nothing", async () => {
    for (const no of [{ error: { code: "55P03" } }, { error: {} }, { data: { ok: true } }])
      expect((await paperPdf(db(no), "t", ID, { print: true })).kind).toBe("failed");
    expect((await paperPdf(db({ data: { ok: false, reason: "not_found" } }), "t", ID, { print: true })).kind).toBe("not_found");
    expect(drawn).toEqual([]);
  });

  it("one that can't be drawn uses up no original", async () => {
    fits.yes = false;
    expect((await paperPdf(db({}), "t", ID, { print: true })).kind).toBe("failed");
    expect(prints()).toEqual([]);
  });
});
