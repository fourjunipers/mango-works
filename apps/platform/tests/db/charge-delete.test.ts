/**
 * A charge is voided, never deleted (20270101003660): the service role has
 * no right to delete one; a shop's own delete still takes its charges along,
 * because a cascade runs as the table's owner.
 */
import { describe, expect, it } from "vitest";
import { createTenant, deleteTenant, serviceClient, sqlValue } from "./helpers";
import { addCharge, makeOrder } from "./ledger";

describe("deleting a charge", () => {
  it("is refused to the server, and the charge stays; deleting its shop takes the charges along", async () => {
    const shop = await createTenant("charge-delete");
    const left = () =>
      sqlValue(`select count(*) from platform.order_charges where tenant_id = '${shop.id}';`);
    try {
      const charge = await addCharge(shop, await makeOrder(shop), { total: 10000 });
      const { error } = await serviceClient().from("order_charges").delete().eq("id", charge);
      expect(error).toMatchObject({ code: "42501" });
      expect(left()).toBe("1");
    } finally {
      await deleteTenant(shop);
    }
    expect(left()).toBe("0");
  });
});
