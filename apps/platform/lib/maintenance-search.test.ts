import { describe, expect, it } from "vitest";
import { matchesText, matchesUnit } from "./fleet-list";

/** The Maintenance search also finds a vehicle by its notes (fleet care 3). */

const unit = {
  plate: "1กข 4822",
  frame_number: "FRAME123",
  engine_number: "ENG456",
  notes: "Rattle from the rear brake. Customer's favourite.",
};

describe("matchesUnit", () => {
  it.each(["4822", "frame12", "eng45", "  RATTLE  ", "rear brake"])(
    "finds a vehicle by %j",
    (q) => expect(matchesUnit(unit, q)).toBe(true),
  );

  it("finds nothing the vehicle does not say", () => {
    expect(matchesUnit(unit, "gearbox")).toBe(false);
  });

  it("matches a vehicle with no notes by its numbers, and an empty search matches all", () => {
    const bare = { ...unit, notes: null };
    expect(matchesUnit(bare, "4822")).toBe(true);
    expect(matchesUnit(bare, "rattle")).toBe(false);
    expect(matchesUnit(bare, "")).toBe(true);
  });

  it("leaves the Fleet list's own search (plate, frame, engine) as it was", () => {
    expect(matchesText(unit, "rattle")).toBe(false);
  });
});
