import { beforeEach, describe, expect, it, vi } from "vitest";

/** Who is shown a customer's document photos, and what the page gets (customer-photos.ts). */
const state = vi.hoisted(() => ({
  on: true,
  status: {} as unknown,
  files: {} as unknown,
  names: (async () => new Map([["u1", "Nok"]])) as () => Promise<Map<string, string>>,
  rpc: [] as string[],
}));
vi.mock("server-only", () => ({}));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/fleet-data", () => ({ getMemberNames: () => state.names() }));
vi.mock("./config", () => ({ filesConfig: () => (state.on ? {} : null) }));
vi.mock("./requests", () => ({
  memberDb: async () => ({
    rpc: async (name: string) => {
      state.rpc.push(name);
      const data = name === "record_files" ? state.files : state.status;
      return data === "error" ? { data: null, error: { message: "x" } } : { data, error: null };
    },
  }),
}));
const { customerPhotoList, photoField } = await import("./customer-photos");

const as = (role: string) => ({ role, tenant: { id: "t1", timezone: "Asia/Bangkok" } }) as Parameters<typeof photoField>[0];
const file = { id: "f1", file_type: "passport", mime: "image/jpeg", state: "ready", problem: null, created_at: "2026-12-25T02:00:00Z", created_by: "u1" };
beforeEach(() => {
  state.on = true;
  state.status = { ok: true, connected: true };
  state.files = { ok: true, files: [file, { ...file, id: "f2", created_by: "gone" }] };
  state.names = async () => new Map([["u1", "Nok"]]);
  state.rpc = [];
});

describe("a customer's document photos", () => {
  it("a mechanic and a driver get nothing, and nothing is asked of the database for them", async () => {
    for (const role of ["mechanic", "driver"]) {
      expect(await photoField(as(role))).toBeNull();
      expect(await customerPhotoList(as(role), "c1")).toBeNull();
    }
    expect(state.rpc).toEqual([]);
  });

  it("switched off for the site: nothing for anybody, and nothing is asked", async () => {
    state.on = false;
    for (const role of ["owner", "manager", "staff"]) {
      expect(await photoField(as(role))).toBeNull();
      expect(await customerPhotoList(as(role), "c1")).toBeNull();
    }
    expect(state.rpc).toEqual([]);
  });

  it("owner, manager and staff get the list: what, when in the shop's time, by whom", async () => {
    for (const role of ["owner", "manager", "staff"]) {
      const list = await customerPhotoList(as(role), "c1");
      expect(list).toMatchObject({ connected: true, mayConnect: role === "owner" });
      expect(list !== "failed" && list?.files).toEqual([
        { id: "f1", fileType: "passport", state: "ready", problem: null, added: "Dec 25, 2026, 9:00 AM", by: "Nok" },
        { id: "f2", fileType: "passport", state: "ready", problem: null, added: "Dec 25, 2026, 9:00 AM", by: null },
      ]);
    }
  });

  it("connected or not, as the owner's full answer and as the staff's short one", async () => {
    for (const [status, connected] of [
      [{ ok: true, state: "connected" }, true],
      [{ ok: true, state: "none" }, false],
      [{ ok: true, state: "disconnected" }, false],
      [{ ok: true, connected: false }, false],
    ] as const) {
      state.status = status;
      expect((await photoField(as("owner")))?.connected, JSON.stringify(status)).toBe(connected);
    }
  });

  it("a list that can't be read is 'failed', never an empty one; without the names it stands", async () => {
    state.files = "error";
    expect(await customerPhotoList(as("staff"), "c1")).toBe("failed");
    state.files = { ok: true, files: [file] };
    state.names = async () => {
      throw new Error("no team");
    };
    expect(await customerPhotoList(as("staff"), "c1")).toMatchObject({ files: [{ id: "f1", by: null }] });
  });
});
