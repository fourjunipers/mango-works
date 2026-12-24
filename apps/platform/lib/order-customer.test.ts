import { describe, expect, it } from "vitest";
import { mayAddCustomer } from "./order-customer";

const order = { customer: null, channel: "walk_in", status: "reserved" as const };

describe("mayAddCustomer(): only an order without a customer, before it is closed", () => {
  it.each(["draft", "held", "reserved", "picked_up", "returned"] as const)("%s: yes", (status) => {
    expect(mayAddCustomer({ ...order, status })).toBe(true);
  });
  it.each(["canceled", "archived", "requested"] as const)("%s: no", (status) => {
    expect(mayAddCustomer({ ...order, status })).toBe(false);
  });
  it("a customer is there: never", () => {
    expect(mayAddCustomer({ ...order, customer: { id: "c" } })).toBe(false);
  });
  it.each(["booking_page", "marketplace", "api"])("made online (%s): no", (channel) => {
    expect(mayAddCustomer({ ...order, channel })).toBe(false);
  });
});
