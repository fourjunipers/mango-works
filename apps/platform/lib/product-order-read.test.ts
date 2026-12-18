import { describe, expect, it, vi } from "vitest";
import { fakeClient } from "@/tests/fake-table";

/**
 * getProductOrder() (issue 251): its list is sent to move_product() as the
 * order on screen (p_current_order), so it is read by key (keysetPages()),
 * not by offset. By offset, a product deleted between two pages shifts the
 * next page up by one and the product that moved into its place is skipped.
 */

const state = vi.hoisted(() => ({
  client: null as unknown,
}));

vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => state.client,
}));

const { getProductOrder } = await import("./fleet-data");

const TENANT = "00000000-0000-4000-8000-0000000000a1";

const productId = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

describe("getProductOrder", () => {
  it("skips no product when one already read is deleted between two pages", async () => {
    const rows = Array.from({ length: 1_500 }, (_, i) => ({
      id: productId(i + 1),
      tenant_id: TENANT,
      name: `Product ${i + 1}`,
      sort_position: null,
    }));
    const all = rows.map((row) => row.id);
    const tables = { products: rows };
    const inner = fakeClient(tables);
    let reads = 0;
    state.client = {
      from(name: string) {
        reads += 1;
        // After the first page: a product on it is deleted.
        if (reads === 2) rows.splice(10, 1);
        return inner.from(name);
      },
    };

    const products = await getProductOrder(TENANT);

    expect(reads).toBe(2);
    // Every product there was when the read began, in id order: the one
    // deleted after it was read stays, and none after it is skipped.
    expect(products.map((p) => p.id)).toEqual(all);
  });
});
