import { describe, expect, it } from "vitest";
import { readDetails, readRequest } from "./booking-page-form";

const typed = { name: " Anna Berg ", phone: "+49 171 1234567", email: "anna@example.test", hotel: "" };
const request = {
  shop: "bsr",
  key: "7d1c1f6e-0000-4000-8000-000000000001",
  times: { from: "2027-01-14T10:00", to: "2027-01-15T10:00" },
  bike: "20000000-0000-4000-8000-000000000001",
  bikes: 1,
  extras: [],
  seen: "130000",
  details: typed,
};

describe("what a customer types", () => {
  it("is trimmed; no hotel is none", () => {
    expect(readDetails(typed)).toEqual({
      ok: true,
      details: { name: "Anna Berg", phone: "+49 171 1234567", email: "anna@example.test", hotel: null },
    });
  });
  it("the phone needs its country's code, typed any usual way", () => {
    for (const good of ["+49 171 1234567", "0049 171/1234567".replace("/", " "), "+49 (0) 171-1234567", "+66 81.234.5678"])
      expect(readDetails({ ...typed, phone: good }).ok, good).toBe(true);
    for (const wrong of ["0171 1234567", "081 234 5678", "+49", "+49 abc", "", "+0171 1234567", "+123456789012345678"])
      expect(readDetails({ ...typed, phone: wrong }), wrong).toEqual({ ok: false, errors: { phone: "phone" } });
  });
  it("name and email are needed, and nothing is longer than the database takes", () => {
    expect(readDetails({ name: " ", phone: "", email: "anna@", hotel: "x".repeat(501) })).toEqual({
      ok: false,
      errors: { name: "name", phone: "phone", email: "email", hotel: "hotel" },
    });
    for (const email of ["a b@c.de", "a@b", "@b.de", "a@@b.de", `${"a".repeat(320)}@b.de`])
      expect(readDetails({ ...typed, email }).ok, email).toBe(false);
    expect(readDetails({ ...typed, name: "x".repeat(201) }).ok).toBe(false);
  });
});

describe("what the browser sends", () => {
  it("is taken as it is only in the page's own shape", () => {
    expect(readRequest(request)).toEqual(request);
    for (const wrong of [
      null,
      [],
      "x",
      { ...request, shop: "../x" },
      { ...request, key: "1" },
      { ...request, times: null },
      { ...request, times: { from: "x", to: "y" } },
      { ...request, bike: 5 },
      { ...request, bikes: "1" },
      { ...request, extras: "all" },
      { ...request, extras: ["x"] },
      { ...request, extras: Array(6).fill(request.bike) },
      { ...request, seen: 130000 },
      { ...request, seen: "1".repeat(20) },
      { ...request, details: { ...typed, name: 5 } },
    ])
      expect(readRequest(wrong), JSON.stringify(wrong)).toBeNull();
    // More than asked for is left behind.
    expect(readRequest({ ...request, tenant_id: "x" })).toEqual(request);
  });
  it("what was shown as paid now goes with the total: whole minor units, or not there at all", () => {
    expect(readRequest({ ...request, seenNow: "16000" })).toMatchObject({ seenNow: "16000" });
    expect(readRequest(request)).not.toHaveProperty("seenNow");
    for (const seenNow of ["", "-1", "1.5", "1e3", 16000, null, "1".repeat(16)])
      expect(readRequest({ ...request, seenNow }), String(seenNow)).toBeNull();
  });
});
