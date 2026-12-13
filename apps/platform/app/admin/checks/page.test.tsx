/**
 * The platform-admin checks page (neon-move-plan.md, stage 5 build outline,
 * row 5.6), rendered to HTML (no DOM test setup in apps/platform:
 * react-dom/server). The gate is the platform-admin check
 * (lib/platform-admin.ts: a row of platform.platform_admins, read through the
 * user's own client, as the catalog page reads it): signed out goes to
 * /login; a shop's staff, a Moto Mangos admin and anyone else with no row get
 * "not found". A platform admin sees the kid the site signs with, and no key
 * material; with the switch off, no button.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import { signerImports } from "@mango/db/testing/signer-imports";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

const state = vi.hoisted(() => ({
  user: null as null | { id: string; email: string | undefined },
  adminRows: [] as { user_id: string }[],
  kid: "smoke56-2026-12" as string | null,
  on: true,
  checksRun: 0,
}));

vi.mock("@/lib/session", () => ({ getUser: async () => state.user }));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    from: (table: string) => ({
      select: async () =>
        table === "platform_admins"
          ? { data: state.adminRows, error: null }
          : { data: null, error: { code: "42P01" } },
    }),
  }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock("@mango/db/signer", () => ({
  signingKid: () => {
    if (state.kid === null) throw new Error("signer: no key");
    return state.kid;
  },
}));
vi.mock("@mango/db/auth/switch", () => ({ onBetterAuth: () => state.on }));
vi.mock("@mango/db/smoke", () => ({
  runLiveChecks: async () => {
    state.checksRun++;
    return { ran: false };
  },
}));
// The page's own provider (as the catalog page's) reads Next's request
// config, which a test has none of: with no props it passes its children on.
vi.mock("next-intl", async (original) => {
  const real = await original<typeof import("next-intl")>();
  return {
    ...real,
    NextIntlClientProvider: (
      props: React.ComponentProps<typeof real.NextIntlClientProvider>,
    ) =>
      props.locale ? <real.NextIntlClientProvider {...props} /> : props.children,
  };
});
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({ locale: "en", messages: en, namespace: namespace as never }),
}));

const { default: ChecksPage } = await import("./page");

async function render() {
  const page = await ChecksPage();
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {page}
    </NextIntlClientProvider>,
  );
}

const ADMIN = { id: "a0000000-0000-4000-8000-000000000001", email: "staff@mango.example" };

beforeEach(() => {
  state.user = ADMIN;
  state.adminRows = [{ user_id: ADMIN.id }];
  state.kid = "smoke56-2026-12";
  state.on = true;
  state.checksRun = 0;
});

describe("the gate: platform admins only", () => {
  it("signed out: to /login, back here after", async () => {
    state.user = null;
    await expect(render()).rejects.toThrow(
      "REDIRECT /login?next=%2Fadmin%2Fchecks",
    );
  });

  it.each([
    ["a shop's staff"],
    ["a Moto Mangos admin"],
    ["a user with no membership"],
  ])("%s (no platform_admins row): not found, and no check runs", async () => {
    state.user = { id: "b0000000-0000-4000-8000-000000000002", email: undefined };
    state.adminRows = [];
    await expect(render()).rejects.toThrow("NOT_FOUND");
    expect(state.checksRun).toBe(0);
  });
});

describe("a platform admin", () => {
  it("sees the kid the site signs with, the button, and no key material", async () => {
    const html = await render();
    expect(html).toContain("smoke56-2026-12");
    expect(html).toContain(en.AdminChecks.run);
    expect(html).not.toMatch(/"(d|x|y|kty|crv)"\s*:|PRIVATE|BEGIN/);
    // The page runs nothing until the button is pressed.
    expect(state.checksRun).toBe(0);
  });

  it("with no signing key: says so, with no error text", async () => {
    state.kid = null;
    const html = await render();
    expect(html).toContain(en.AdminChecks.noKey);
    expect(html).not.toContain("signer: no key");
  });

  it("with the switch off: says so, and offers no button", async () => {
    state.on = false;
    const html = await render();
    expect(html).toContain(en.AdminChecks.switchOff);
    expect(html).not.toContain(en.AdminChecks.run);
  });

  it("the page takes only signingKid() from the signer", () => {
    const source = readFileSync(join(import.meta.dirname, "page.tsx"), "utf8");
    // Every form of import, in either quote (signerImports(), 5.6 review point 4).
    expect(signerImports(source)).toEqual(["signingKid"]);
  });
});
