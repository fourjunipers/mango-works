/**
 * The passport number on the customer's form (file storage part 4b), in a
 * real browser. Every number is made up. What our server does with it:
 * app/[tenant]/customers/passport-number.test.ts.
 */
import { describe, expect, it } from "vitest";
import { calls, ID, page, show } from "../../tests/customer-browser";

describe("the passport number on the form", () => {
  const customer = { id: ID, updatedAt: "2026-12-22T03:00:00.123456+00:00" };
  const empty = { full_name: "Made Up", phone: "", email: "", line_id: "", nationality: "", language: "", local_address: "", notes: "", tags: [] };
  const edit = (passport_number: string | undefined, more: object = {}) => ({
    customer,
    initial: { ...empty, ...(passport_number === undefined ? {} : { passport_number }) },
    ...more,
  });
  const box = () => page().getByLabel("Passport number", { exact: true });
  const saveIt = () => page().getByRole("button", { name: "Save customer" }).click();
  const reply = { saveCustomer: { ok: true, id: ID } };
  const changes = async () => (await calls("saveCustomer")).map((args) => (args[1] as { changes: object }).changes);

  it("is shown, sent only when it was changed, and not remembered or spell-checked by the browser", async () => {
    await show("form", edit("ZZ9876543"), reply);
    expect(await box().inputValue()).toBe("ZZ9876543");
    expect(await box().getAttribute("autocomplete")).toBe("off");
    expect(await box().getAttribute("spellcheck")).toBe("false");
    expect(await box().getAttribute("name")).toBeNull();
    await page().getByLabel("Phone", { exact: true }).fill("1");
    await saveIt();
    await expect.poll(changes).toEqual([{ phone: "1" }]);
    await show("form", edit("ZZ9876543"), reply);
    await box().fill("ZZ1");
    await saveIt();
    await expect.poll(changes).toEqual([{ passport_number: "ZZ1" }]);
  });

  it("can't be read any more: says so; saved as it is, nothing is cleared", async () => {
    await show("form", edit("", { numberUnreadable: true }), reply);
    await page().getByText("Can't be read, type it again.").waitFor();
    await box().fill("A");
    await box().fill("");
    await page().getByLabel("Phone", { exact: true }).fill("1");
    await saveIt();
    await expect.poll(changes).toEqual([{ phone: "1" }]);
  });

  it("too long, or letters no passport has: said at the field, nothing is sent", async () => {
    await show("form", edit(""), reply);
    await box().fill("1".repeat(31));
    await saveIt();
    await page().getByRole("alert").getByText("This is too long.").waitFor();
    await box().fill("ก1");
    await saveIt();
    await page().getByRole("alert").getByText("Use only the letters A to Z, digits, spaces, / and -.").waitFor();
    expect(await changes()).toEqual([]);
  });

  it("someone saved another number meanwhile: after Reload theirs is shown beside what was typed", async () => {
    await show("form", edit("ZZ1"), { saveCustomer: { ok: false, reason: "stale" } });
    await box().fill("ZZ2");
    await saveIt();
    await page().getByRole("button", { name: "Reload" }).waitFor();
    expect(await box().inputValue()).toBe("ZZ2");
  });

  it("switched off: no field", async () => {
    await show("form", edit(undefined), reply);
    await page().getByLabel("Phone", { exact: true }).waitFor();
    expect(await box().count()).toBe(0);
  });
});
