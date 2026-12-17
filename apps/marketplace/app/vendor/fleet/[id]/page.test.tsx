/**
 * Issue #284 D (#280 point 5's reason, in the page): the model's photo
 * folder, its bound save and delete and its extras use the model's id as
 * the row has it (lower case), never the URL's. An upper-case id in a
 * hand-typed URL still finds the row (Postgres's uuid `=` ignores case), so
 * a page that passed the URL's id on would upload into an upper-case folder
 * that the save then refuses, leaving the file an orphan.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SHOP = "a1111111-1111-4111-8111-11111111111a";
const MODEL = "b3333333-3333-4333-8333-33333333333b";
const OTHER_MODEL = "c4444444-4444-4444-8444-44444444444c";

type Props = Record<string, unknown>;
const state = vi.hoisted(() => ({
  modelForm: null as Record<string, unknown> | null,
  deleteForm: null as Record<string, unknown> | null,
}));

vi.mock("server-only", () => ({}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("@/i18n/vendor", () => ({ getVendorLocale: async () => "en" }));
vi.mock("@/lib/auth/session", () => ({
  requireVendorShop: async () => ({ id: SHOP }),
}));
vi.mock("@/app/vendor/actions/fleet", () => ({
  saveModelPage: vi.fn(async () => ({ status: "saved" })),
  deleteModel: vi.fn(async () => ({ status: "idle" })),
}));
vi.mock("./model-form", () => ({
  ModelForm: (props: Props) => {
    state.modelForm = props;
    return null;
  },
  DeleteModelForm: (props: Props) => {
    state.deleteForm = props;
    return null;
  },
}));

/** The rows each table answers, whatever the filters (the page reads one shop's). */
const TABLES: Record<string, unknown[]> = {
  bike_models: [
    {
      id: MODEL,
      shop_id: SHOP,
      photos: [],
      catalog: {
        make: "Honda",
        model: "PCX",
        year_from: null,
        year_to: null,
        cc: 160,
        status: "approved",
      },
    },
  ],
  price_days: [],
  bike_model_policies: [],
  shop_policies: [{ deposit_amount: null }],
  shop_extras: [
    {
      id: "e1",
      name: "Helmet for this model",
      active: true,
      all_models: false,
      shop_extra_models: [{ bike_model_id: MODEL }],
    },
    {
      id: "e2",
      name: "Rack for another model",
      active: true,
      all_models: false,
      shop_extra_models: [{ bike_model_id: OTHER_MODEL }],
    },
  ],
  shops: [{}],
};
/** A query builder whose every step is itself, answering the table's rows. */
const query = (rows: unknown[]): unknown =>
  new Proxy(() => undefined, {
    get: (_t, prop) =>
      prop === "then"
        ? (resolve: (v: unknown) => void) =>
            resolve({ data: structuredClone(rows), error: null })
        : () => query(rows),
  });
vi.mock("@mango/db/server", () => ({
  createClient: async () => ({
    from: (table: string) => query(TABLES[table] ?? []),
  }),
}));

const { default: ModelPage } = await import("./page");
const fleet = await import("@/app/vendor/actions/fleet");

async function render(id: string) {
  const page = await ModelPage({
    params: Promise.resolve({ id }),
    searchParams: Promise.resolve({}),
  } as Parameters<typeof ModelPage>[0]);
  return renderToStaticMarkup(page);
}

beforeEach(() => {
  state.modelForm = null;
  state.deleteForm = null;
  vi.mocked(fleet.saveModelPage).mockClear();
  vi.mocked(fleet.deleteModel).mockClear();
});

describe("/vendor/fleet/[id] with an upper-case id in the URL (issue #284 D)", () => {
  const URL_ID = MODEL.toUpperCase();

  it("gives the photo picker the model's own id, as the row has it", async () => {
    await render(URL_ID);
    expect(state.modelForm?.shopId).toBe(SHOP);
    expect(state.modelForm?.modelId).toBe(MODEL);
  });

  it("binds the save and the delete to the model's own id", async () => {
    await render(URL_ID);
    const form = new FormData();
    await (state.modelForm?.action as (p: unknown, f: FormData) => unknown)(
      { status: "idle" },
      form,
    );
    expect(fleet.saveModelPage).toHaveBeenCalledWith(
      MODEL,
      { status: "idle" },
      form,
    );
    await (state.deleteForm?.action as () => unknown)();
    expect(fleet.deleteModel).toHaveBeenCalledWith(MODEL);
  });

  it("lists the extras offered with this model, and no other's", async () => {
    const html = await render(URL_ID);
    expect(html).toContain("Helmet for this model");
    expect(html).not.toContain("Rack for another model");
    expect(html).not.toContain("noExtras");
  });
});
