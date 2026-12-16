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

const ENTRY = "55555555-5555-4555-8555-555555555555";
const FILE = "66666666-6666-4666-8666-666666666666.webp";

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
  it("createAdminStorageClient(): Supabase Storage with the service-role key", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", value);
    // Issue #280 point 1: the client is the module's own; it is reached
    // through deletePhotos(), whose remove() and info() both go to Storage.
    const { deletePhotos } = await import("../storage");
    await deletePhotos({ bucket: "catalog-photos", entryId: ENTRY }, [
      `${ENTRY}/${FILE}`,
    ]);
    expect(sent.length).toBeGreaterThan(0);
    for (const s of sent) {
      expect(s.url.startsWith(`${SUPABASE_URL}/storage/v1/`)).toBe(true);
      expect(s.headers.get("apikey")).toBe(SERVICE_KEY);
    }
    expect(loaded.signer).toBe(false);
  });
});
