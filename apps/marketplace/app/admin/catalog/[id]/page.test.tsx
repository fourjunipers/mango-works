/**
 * Issue #284 D (#280 point 5's reason, in the page): the catalog entry's
 * stock-photo folder and its bound save use the entry's id as the row has
 * it (lower case), never the URL's. An upper-case id in a hand-typed URL
 * still finds the row (Postgres's uuid `=` ignores case).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ENTRY = "d5555555-5555-4555-8555-55555555555d";

type Props = Record<string, unknown>;
const state = vi.hoisted(() => ({
  catalogForm: null as Record<string, unknown> | null,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ requireAdmin: async () => {} }));
vi.mock("@/app/admin/actions", () => ({
  saveCatalogEntry: vi.fn(async () => ({ status: "saved" })),
  reviewCatalogRequest: vi.fn(async () => {}),
}));
vi.mock("./catalog-form", () => ({
  CatalogForm: (props: Props) => {
    state.catalogForm = props;
    return null;
  },
}));

const ROWS = [
  {
    id: ENTRY,
    make: "Honda",
    model: "PCX",
    year_from: null,
    year_to: null,
    cc: 160,
    status: "approved",
    stock_photo: null,
    request_note: null,
    shop: null,
  },
];
/** A query builder whose every step is itself, answering the entry's row. */
const query = (): unknown =>
  new Proxy(() => undefined, {
    get: (_t, prop) =>
      prop === "then"
        ? (resolve: (v: unknown) => void) =>
            resolve({ data: structuredClone(ROWS), error: null })
        : query,
  });
vi.mock("@mango/db/admin", () => ({
  createAdminClient: () => ({ from: () => query() }),
}));

const { default: AdminCatalogEntryPage } = await import("./page");
const actions = await import("@/app/admin/actions");

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:59999");
  state.catalogForm = null;
  vi.mocked(actions.saveCatalogEntry).mockClear();
});

describe("/admin/catalog/[id] with an upper-case id in the URL (issue #284 D)", () => {
  const URL_ID = ENTRY.toUpperCase();

  async function render() {
    return renderToStaticMarkup(
      await AdminCatalogEntryPage({
        params: Promise.resolve({ id: URL_ID }),
      } as Parameters<typeof AdminCatalogEntryPage>[0]),
    );
  }

  it("gives the photo picker the entry's own id, as the row has it", async () => {
    await render();
    expect(state.catalogForm?.entryId).toBe(ENTRY);
  });

  it("binds the save to the entry's own id", async () => {
    await render();
    const form = new FormData();
    await (state.catalogForm?.action as (p: unknown, f: FormData) => unknown)(
      { status: "idle" },
      form,
    );
    expect(actions.saveCatalogEntry).toHaveBeenCalledWith(
      ENTRY,
      { status: "idle" },
      form,
    );
  });
});
