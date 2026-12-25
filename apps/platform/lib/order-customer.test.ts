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
  it("made on the shop's own booking page: yes, staff change it like any other", () => {
    expect(mayAddCustomer({ ...order, channel: "booking_page" })).toBe(true);
  });
  it("the same while it is still held (not paid or confirmed yet): no, it can only be canceled; the team's own hold: yes", () => {
    expect(mayAddCustomer({ ...order, status: "held", channel: "booking_page" })).toBe(false);
    expect(mayAddCustomer({ ...order, status: "held" })).toBe(true);
  });
  it.each(["marketplace", "api"])("made online by another (%s): no", (channel) => {
    expect(mayAddCustomer({ ...order, channel })).toBe(false);
  });
});
