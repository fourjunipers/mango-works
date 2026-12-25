/**
 * The merge page in a real browser when the first passport number couldn't
 * be put back (review of 25 Dec 2026, 2): said, and still said after Reload.
 * Every number is made up. What our server does: lib/customer-merge-number.test.ts.
 */
import { expect, it } from "vitest";
import { ID, OTHER, page, show, win } from "../../tests/customer-browser";

const none = { full_name: null, phone: null, email: null, line_id: null, nationality: null, language: null, local_address: null };
const side = (id: string, name: string, number: string) => ({
  id, updatedAt: "x", details: { ...none, full_name: name }, shown: { ...none, full_name: name }, archived: false,
  doNotRent: false, reason: null, hasNotes: false, hasTags: false, hasAccount: false, orders: 0, number: { state: "read", number }, photos: 0,
});
const read = { ok: true, sides: [side(ID, "Ann Demo", "ZZ1"), side(OTHER, "Anne Demo", "ZZ2")] };
const merge = async (answer: object) => {
  await show("merge", { read }, { mergeCustomers: answer });
  await page().getByTestId("merge-number").getByRole("radio").nth(1).check();
  await page().getByRole("checkbox").check();
  await page().getByRole("button", { name: "Merge", exact: true }).click();
  await page().getByTestId("merge-refusal").waitFor();
};
const notice = () => page().getByTestId("number-changed");

it("says whose number was changed and must be checked, with the way there, and keeps saying it after Reload", async () => {
  await merge({ ok: false, reason: "stale", numberChanged: true });
  expect(await notice().innerText()).toContain("Ann Demo's passport number was changed. Check it.");
  expect(await notice().getAttribute("role")).toBe("alert");
  expect(await notice().getByRole("link").getAttribute("href")).toBe(`/shop-a/customers/${ID}`);
  await page().getByRole("button", { name: "Reload" }).click();
  await expect.poll(() => win("refreshed")).toBe(1);
  await expect.poll(() => page().getByTestId("merge-refusal").count()).toBe(0);
  expect(await notice().count()).toBe(1);
});

it("a refusal with the number put back says nothing of it", async () => {
  await merge({ ok: false, reason: "stale" });
  expect(await notice().count()).toBe(0);
});
