/**
 * What "Delete product" answers when the database refuses (Phase 3 stage
 * 12, plan §5.3: "A reserved service can't be deleted: offer Retire").
 * Branches on the error's code, never its message (root CLAUDE.md, the
 * Neon move).
 */
import { describe, expect, it } from "vitest";
import { productDeleteRefusal } from "./product-delete";
import en from "../messages/en.json";
import th from "../messages/th.json";

const fk = { code: "23503", message: "anything at all" };

describe("productDeleteRefusal()", () => {
  it("a service an order points at: said in words, and Retire offered", () => {
    expect(productDeleteRefusal(fk, { type: "service", retired: false })).toEqual({
      errors: { form: "serviceOnOrders" },
      offer: "retire",
    });
  });

  it("a retired service: said in words, nothing more to offer", () => {
    expect(productDeleteRefusal(fk, { type: "service", retired: true })).toEqual({
      errors: { form: "serviceOnOrders" },
    });
  });

  it("gear or an item for sale: its stock, as before; a vehicle product: its vehicles", () => {
    for (const type of ["gear", "sale_item"])
      expect(productDeleteRefusal(fk, { type, retired: false })).toEqual({
        errors: { form: "productHasStock" },
      });
    expect(productDeleteRefusal(fk, { type: "vehicle", retired: false })).toEqual({
      errors: { form: "productHasVehicles" },
    });
  });

  it("anything else is not this function's: null", () => {
    expect(productDeleteRefusal(null, { type: "service", retired: false })).toBeNull();
    expect(
      productDeleteRefusal({ code: "42501", message: "" }, { type: "service", retired: false }),
    ).toBeNull();
  });

  it("the words are in English and Thai", () => {
    expect(en.FormErrors.serviceOnOrders).toMatch(/retire/i);
    expect(th.FormErrors.serviceOnOrders).toBeTruthy();
  });
});
