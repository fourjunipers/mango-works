/**
 * Moto Mangos' /admin page shows the kid the site signs with
 * (neon-move-plan.md, stage 5 build outline, row 5.6; Q5 decided (a)):
 * a key rotation reads it here (§8b.7). Admins only, through requireAdmin(),
 * as the rest of the page; everyone else gets "not found" and no kid. The
 * kid is public; no key material is shown, and a signer error's text never.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { signerImports } from "@mango/db/testing/signer-imports";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  admin: true,
  kid: "smoke56-2026-12" as string | null,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({
  requireAdmin: async () => {
    if (!state.admin) throw new Error("NOT_FOUND");
    return { email: "admin@motomangos.example" };
  },
}));
vi.mock("@mango/db/signer", () => ({
  signingKid: () => {
    if (state.kid === null) throw new Error("signer: no key in the variable");
    return state.kid;
  },
}));

/** A query builder whose every step is itself, answering no rows. */
const query = (): unknown =>
  new Proxy(() => undefined, {
    get: (_t, prop) =>
      prop === "then"
        ? (resolve: (v: unknown) => void) => resolve({ data: [], error: null })
        : query,
    apply: () => query(),
  });
vi.mock("@mango/db/admin", () => ({
  createAdminClient: () => ({ from: () => query() }),
}));
vi.mock("@/lib/admin-queue", () => ({ catalogRequestQueue: async () => [] }));
vi.mock("@/components/sign-out-button", () => ({
  SignOutButton: () => null,
}));

const { default: AdminPage } = await import("./page");
const render = async () => renderToStaticMarkup(await AdminPage());

beforeEach(() => {
  state.admin = true;
  state.kid = "smoke56-2026-12";
});

describe("/admin: the signing kid", () => {
  it("an admin sees the kid the site signs with, and no key material", async () => {
    const html = await render();
    expect(html).toContain("smoke56-2026-12");
    expect(html).toMatch(/Signing key/);
    expect(html).not.toMatch(/"(d|x|y|kty|crv)"\s*:|PRIVATE|BEGIN/);
  });

  it("with no signing key: says so, with no error text", async () => {
    state.kid = null;
    const html = await render();
    expect(html).toContain("No signing key on this site");
    expect(html).not.toContain("signer: no key");
  });

  it("anyone else: not found, and no kid is read", async () => {
    state.admin = false;
    state.kid = null; // a read would answer "no key"; there must be none
    await expect(render()).rejects.toThrow("NOT_FOUND");
  });

  it("the page takes only signingKid() from the signer", () => {
    const source = readFileSync(join(import.meta.dirname, "page.tsx"), "utf8");
    // Every form of import, in either quote (signerImports(), 5.6 review point 4).
    expect(signerImports(source)).toEqual(["signingKid"]);
  });
});
