/**
 * The catalog review's server action. A server action is a POST anyone can
 * send, so it checks the platform-admin gate (lib/platform-admin.ts) itself,
 * before the database is asked; review_catalog_request() checks again.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: null as null | { id: string; email: string | undefined },
  adminRows: [] as { user_id: string }[],
  readError: null as null | { code: string },
  calls: [] as { fn: string; args: Record<string, unknown> }[],
}));

vi.mock("@/lib/session", () => ({ getUser: async () => state.user }));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    from: () => ({
      select: async () => ({
        data: state.readError ? null : state.adminRows,
        error: state.readError,
      }),
    }),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      state.calls.push({ fn, args });
      return { data: {}, error: null };
    },
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));

const { reviewRequest } = await import("./actions");

const ENTRY = "c0000000-0000-4000-8000-000000000003";

function form(fields: Record<string, string> = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    id: ENTRY,
    decision: "approve",
    ...fields,
  }))
    data.set(key, value);
  return data;
}

beforeEach(() => {
  state.user = { id: "a0000000-0000-4000-8000-000000000001", email: undefined };
  state.adminRows = [{ user_id: state.user.id }];
  state.readError = null;
  state.calls = [];
});

describe("reviewRequest()", () => {
  it("signed out: to /login, back to the catalog after; nothing called", async () => {
    state.user = null;
    await expect(reviewRequest({}, form())).rejects.toThrow(
      "REDIRECT /login?next=%2Fadmin%2Fcatalog",
    );
    expect(state.calls).toEqual([]);
  });

  it("not a platform admin: not found, nothing called", async () => {
    state.adminRows = [];
    await expect(reviewRequest({}, form())).rejects.toThrow("NOT_FOUND");
    expect(state.calls).toEqual([]);
  });

  it("the admin check can't be read: not found, nothing called", async () => {
    state.readError = { code: "57014" };
    await expect(reviewRequest({}, form())).rejects.toThrow("NOT_FOUND");
    expect(state.calls).toEqual([]);
  });

  it("a platform admin: the review goes through as before", async () => {
    await expect(
      reviewRequest({}, form({ notes: "ok", year_from: "2020", year_to: "" })),
    ).rejects.toThrow("REDIRECT /admin/catalog");
    expect(state.calls).toEqual([
      {
        fn: "review_catalog_request",
        args: {
          p_catalog_id: ENTRY,
          p_approve: true,
          p_notes: "ok",
          p_year_from: 2020,
          p_year_to: undefined,
          p_merge_into: undefined,
        },
      },
    ]);
  });
});
