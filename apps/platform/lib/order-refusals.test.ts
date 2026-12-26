import { expect, it } from "vitest";
import { mayEditDeposit } from "./order-refusals";

it("the deposit's pencil: not on a booking of the shop's own page that isn't paid yet, nor on a canceled or archived order", () => {
  const on = (status: string, channel = "walk_in") => mayEditDeposit({ channel, status });
  expect(on("held", "booking_page")).toBe(false);
  for (const status of ["booked", "draft"]) expect(on(status, "booking_page"), status).toBe(true);
  for (const status of ["draft", "held", "booked"]) expect(on(status), status).toBe(true);
  for (const status of ["canceled", "archived"]) for (const channel of ["walk_in", "booking_page"]) expect(on(status, channel), status).toBe(false);
});
