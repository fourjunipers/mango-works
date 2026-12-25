/**
 * Saving the agreement when the sign-in has ended, or is somebody else's
 * now: an answer, never a redirect or a "not found" page, which would take
 * the typed text with it. The session and the database are stand-ins.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyDraft } from "@/lib/agreement/form";
import en from "@/messages/en.json";
import th from "@/messages/th.json";

const state = vi.hoisted(() => ({
  user: { id: "u1" } as { id: string } | null,
  role: "owner",
  rpc: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  getUser: async () => state.user,
  getMemberships: async () =>
    state.user ? [{ role: state.role, tenant: { id: "t1", slug: "shop" } }] : [],
  requireMembership: async (slug: string) => {
    if (!state.user) throw new Error("NEXT_REDIRECT");
    if (slug !== "shop") throw new Error("NEXT_NOT_FOUND");
    return { membership: { role: state.role, tenant: { id: "t1", slug: "shop" } } };
  },
}));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({ rpc: state.rpc }) }));

const { saveAgreementAction } = await import("./actions");
const draft = { ...emptyDraft(), en: { ...emptyDraft().en, terms: "a" } };

beforeEach(() => {
  state.user = { id: "u1" };
  state.role = "owner";
  state.rpc.mockReset().mockResolvedValue({ data: { ok: true, version: 1 }, error: null });
});

describe("saveAgreementAction()", () => {
  it("saves for the member's own shop", async () => {
    expect(await saveAgreementAction("shop", 0, draft)).toEqual({ ok: true, version: 1 });
    expect(state.rpc).toHaveBeenCalledWith("save_agreement_terms", expect.objectContaining({ p_tenant_id: "t1" }));
  });
  it("a sign-in that has ended is answered, and nothing is sent", async () => {
    state.user = null;
    expect(await saveAgreementAction("shop", 0, draft)).toEqual({ ok: false, reason: "signed_out" });
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it("signed in meanwhile as somebody who isn't in the shop, or may not: not_allowed", async () => {
    expect(await saveAgreementAction("other", 0, draft)).toEqual({ ok: false, reason: "not_allowed" });
    state.role = "staff";
    expect(await saveAgreementAction("shop", 0, draft)).toEqual({ ok: false, reason: "not_allowed" });
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it("the words say what to do, and so do those for no answer", () => {
    const hint = "Please sign in again in another tab, then press Save";
    expect(en.Settings.agreement.errors).toHaveProperty("signed_out", expect.stringContaining(hint));
    expect(en.Settings.agreement.errors.no_answer).toContain("sign in again in another tab, then press Save");
    expect(th.Settings.agreement.errors).toHaveProperty("signed_out", expect.stringContaining("แท็บ"));
    expect(th.Settings.agreement.errors.no_answer).toContain("แท็บ");
  });
});
