/**
 * saveStaffPermissionsAction() changes what staff may do, so it asks for a
 * fresh session (neon-move-plan.md §8b.5) before any database call. The other
 * order settings change no access and do not.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../messages/en.json";
import th from "../../../../messages/th.json";

const state = vi.hoisted(() => ({
  signInAgain: false as boolean | "unavailable",
  role: "owner",
  /** What was asked, in order. */
  calls: [] as string[],
}));

vi.mock("@/lib/fresh-session", () => ({
  mustSignInAgain: async () => {
    state.calls.push("fresh");
    return state.signInAgain;
  },
}));
vi.mock("@/lib/session", () => ({
  requireMembership: async (slug: string) => {
    state.calls.push(`membership ${slug}`);
    return { membership: { role: state.role, tenant: { id: "t-1" } } };
  },
}));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    rpc: async (name: string) => {
      state.calls.push(name);
      return { data: { ok: true }, error: null };
    },
  }),
}));
vi.mock("next/cache", () => ({
  revalidatePath: (path: string) => state.calls.push(`revalidate ${path}`),
}));

const { saveOrderSettingsAction, saveStaffPermissionsAction } =
  await import("./actions");

const form = () => {
  const data = new FormData();
  data.set("slug", "shop");
  data.set("staff_can_refund", "on");
  return data;
};

beforeEach(() => {
  state.signInAgain = false;
  state.role = "owner";
  state.calls = [];
});

describe("saveStaffPermissionsAction()", () => {
  it("no fresh session: sign in again, nothing read or changed", async () => {
    state.signInAgain = true;
    expect(await saveStaffPermissionsAction({}, form())).toEqual({
      errors: { form: "errors.signInAgain" },
    });
    expect(state.calls).toEqual(["fresh"]);
  });

  it("the sign-in provider is down: try again, nothing read or changed", async () => {
    state.signInAgain = "unavailable";
    expect(await saveStaffPermissionsAction({}, form())).toEqual({
      errors: { form: "errors.saveFailed" },
    });
    expect(state.calls).toEqual(["fresh"]);
  });

  it("a fresh session is asked for first, then the permissions are saved", async () => {
    expect(await saveStaffPermissionsAction({}, form())).toEqual({ ok: true });
    expect(state.calls).toEqual([
      "fresh",
      "membership shop",
      "save_staff_permissions",
      "revalidate /shop",
    ]);
  });

  it("the role is still checked", async () => {
    state.role = "staff";
    expect(await saveStaffPermissionsAction({}, form())).toEqual({
      errors: { form: "errors.ownerOrManager" },
    });
    expect(state.calls).toEqual(["fresh", "membership shop"]);
  });

  it("the words are the Team screen's, in both languages", () => {
    for (const messages of [en, th])
      expect(messages.Settings.orders.errors).toHaveProperty(
        "signInAgain",
        messages.Team.errorSignInAgain,
      );
  });

  it("the other order settings do not ask", async () => {
    await saveOrderSettingsAction({}, form());
    expect(state.calls).not.toContain("fresh");
  });
});
