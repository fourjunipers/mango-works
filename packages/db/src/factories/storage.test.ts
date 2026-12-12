/**
 * `@mango/db/storage` (neon-move-plan.md, stage 5 build outline, row 5.1):
 * `.storage` is not on the Neon side, so the marketplace files that upload
 * or remove photos get their storage client here, and it always uses
 * Supabase, whatever the switch says, until stage 6's module replaces it.
 * No site turns the switch on before stage 8, which needs stage 6.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ANON_KEY,
  recordFetch,
  SERVICE_KEY,
  SUPABASE_URL,
  type Sent,
} from "./harness";

const loaded = vi.hoisted(() => ({ signer: false }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => [], set: () => {} }),
}));
vi.mock("../signer/index.ts", () => {
  loaded.signer = true;
  return {};
});

let sent: Sent[];

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", ANON_KEY);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
  vi.stubEnv(
    "MW_DATA_API_URL",
    "https://ep-test.apirest.example.test/app/rest/v1",
  );
  sent = recordFetch();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each([
  ["off", undefined],
  ["on", "better-auth"],
])("the switch %s", (_, value) => {
  it("createStorageClient(): Supabase Storage, as the signed-in user (anon key and the session's cookies)", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", value);
    const { createStorageClient } = await import("../storage");
    await (
      await createStorageClient()
    )
      .from("model-photos")
      .remove(["a/b.jpg"]);
    expect(sent).toHaveLength(1);
    expect(sent[0].url.startsWith(`${SUPABASE_URL}/storage/v1/`)).toBe(true);
    expect(sent[0].headers.get("apikey")).toBe(ANON_KEY);
    expect(loaded.signer).toBe(false);
  });

  it("createAdminStorageClient(): Supabase Storage with the service-role key", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", value);
    const { createAdminStorageClient } = await import("../storage");
    await createAdminStorageClient().from("catalog-photos").list("x");
    expect(sent).toHaveLength(1);
    expect(sent[0].url.startsWith(`${SUPABASE_URL}/storage/v1/`)).toBe(true);
    expect(sent[0].headers.get("apikey")).toBe(SERVICE_KEY);
    expect(loaded.signer).toBe(false);
  });
});
