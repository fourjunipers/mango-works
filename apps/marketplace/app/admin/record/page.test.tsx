/** Admin › Record: the newest admin actions, who, what and how each ended. */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { AdminRecord } from "@/lib/admin-record";

const state = vi.hoisted(() => ({ admin: true, rows: [] as unknown[] }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({
  requireAdmin: async () => {
    if (!state.admin) throw new Error("NOT_FOUND");
  },
}));
vi.mock("@mango/db/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/admin-record", () => ({ newestRecords: async () => state.rows }));

const { default: RecordPage } = await import("./page");
const render = async () => renderToStaticMarkup(await RecordPage());
const row = (r: Partial<AdminRecord>): AdminRecord => ({
  id: 1, at: "2026-12-20T03:00:00Z", who: "Som", action: "setBoost", subject: "shop",
  subjectId: "11111111", detail: "featured", outcome: "done", ...r,
});

beforeEach(() => {
  state.admin = true;
  state.rows = [];
});

it("shows when (Bangkok), who, what, the new value and how it ended, in words", async () => {
  state.rows = [row({}), row({ id: 2, outcome: "failed" }), row({ id: 3, outcome: null, action: "somethingNew" })];
  const html = await render();
  for (const text of ["20 Dec 2026", "10:00", "Som", "Set the boost level", "featured", "Done", "Failed", "Not known", "somethingNew"])
    expect(html).toContain(text);
});

it("empty: says so", async () => {
  expect(await render()).toContain("Nothing yet");
});

it("admins only", async () => {
  state.admin = false;
  await expect(render()).rejects.toThrow("NOT_FOUND");
});
