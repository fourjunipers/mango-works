import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * moveProduct() (issue 251): "Move up", "Move down" and a drag answer with
 * what went wrong, so the list can say so, rather than leave the order as it
 * was without a word. The session, the product read and the database client
 * are stand-ins.
 */

const state = vi.hoisted(() => ({
  role: "owner" as string,
  readFails: false,
  rpcError: null as { code?: string; message?: string } | null,
  rpc: vi.fn(),
  refreshed: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: state.refreshed }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({
    membership: { role: state.role, tenant: { id: "t1", slug: "bsr" } },
  }),
}));
vi.mock("@/lib/fleet-data", () => ({
  getLocations: async () => [],
  getProductOrder: async () => {
    if (state.readFails) throw new Error("read failed");
    return [
      { id: A, name: "A", sort_position: null },
      { id: B, name: "B", sort_position: null },
    ];
  },
}));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    rpc: async (name: string, args: unknown) => {
      state.rpc(name, args);
      return { data: null, error: state.rpcError };
    },
  }),
}));

const { moveProduct } = await import("./actions");

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";

function form(fields: Record<string, string> = {}) {
  const data = new FormData();
  const all = { slug: "bsr", id: B, target: A, place: "before", ...fields };
  for (const [name, value] of Object.entries(all)) data.set(name, value);
  return data;
}

beforeEach(() => {
  state.role = "owner";
  state.readFails = false;
  state.rpcError = null;
  state.rpc.mockClear();
  state.refreshed.mockClear();
});

describe("moveProduct", () => {
  it("answers ok after a move, and the lists are drawn again", async () => {
    await expect(moveProduct({}, form())).resolves.toEqual({ ok: true });
    expect(state.rpc).toHaveBeenCalledWith("move_product", {
      p_product_id: B,
      p_target_id: A,
      p_place: "before",
      p_current_order: [A, B],
    });
    expect(state.refreshed).toHaveBeenCalled();
  });

  it("answers with an error when the products can't be read, and moves nothing", async () => {
    state.readFails = true;
    await expect(moveProduct({}, form())).resolves.toEqual({
      errors: { form: "moveFailed" },
    });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("answers with an error when the database refuses the move", async () => {
    state.rpcError = { code: "P0001", message: "invalid_move" };
    await expect(moveProduct({}, form())).resolves.toEqual({
      errors: { form: "moveFailed" },
    });
  });

  it("answers not allowed when the database says so", async () => {
    state.rpcError = { code: "42501", message: "only_owner_or_manager" };
    await expect(moveProduct({}, form())).resolves.toEqual({
      errors: { form: "notAllowed" },
    });
  });

  it("answers not allowed for someone who can't reorder, and moves nothing", async () => {
    state.role = "mechanic";
    await expect(moveProduct({}, form())).resolves.toEqual({
      errors: { form: "notAllowed" },
    });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("answers with an error for a move it can't read, and moves nothing", async () => {
    await expect(moveProduct({}, form({ place: "sideways" }))).resolves.toEqual(
      { errors: { form: "moveFailed" } },
    );
    await expect(moveProduct({}, form({ target: "x" }))).resolves.toEqual({
      errors: { form: "moveFailed" },
    });
    expect(state.rpc).not.toHaveBeenCalled();
  });
});
