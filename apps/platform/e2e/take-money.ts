import { expect, type Page } from "@playwright/test";

/**
 * The money windows of the order page, for the browser tests: opened, typed
 * into and pressed here and nowhere else, so that a change of the window is a
 * change of this file. In English. Refunds, and deposits given back, have
 * windows of their own and are not here.
 */

export type Way = "Cash" | "Transfer" | "Credit card" | "Other";
export type Part = "rental" | "deposit";
/** One press: what is paid with it, in major units; "shown" is what the window fills in. */
export type Press = {
  rental?: number | string;
  deposit?: number | string;
  way?: Way;
};

/** The window's own parts. */
export function moneyWindow(page: Page) {
  const dialog = page.getByRole("dialog");
  return {
    dialog,
    rental: dialog.getByLabel("Amount", { exact: true }),
    deposit: dialog.getByLabel("Amount", { exact: true }),
    /** The button that takes the money. */
    take: dialog.getByRole("button", { name: "Record", exact: true }),
  };
}

/** Opens the window: "Take payment" on the page, or "Take deposit" on the deposit's line. */
export async function openMoney(page: Page, part: Part = "rental") {
  await page
    .getByRole("button", { name: part === "rental" ? "Take payment" : "Take deposit", exact: true })
    .first()
    .click();
  const open = moneyWindow(page);
  await expect(
    open.dialog.getByRole("heading", { name: part === "rental" ? "Take payment" : "Take deposit" }),
  ).toBeVisible();
  return open;
}

/** The same window by the menu behind the dots, which also opens when nothing is owed. */
export async function openMoneyByMenu(page: Page) {
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Take payment" }).click();
  const open = moneyWindow(page);
  await expect(open.dialog.getByRole("heading", { name: "Take payment" })).toBeVisible();
  return open;
}

/** Types one press into the open window and presses; waits for no answer. */
export async function pressMoney(page: Page, press: Press) {
  const open = moneyWindow(page);
  const part: Part = press.rental === undefined ? "deposit" : "rental";
  const amount = press[part];
  if (amount !== undefined && amount !== "shown") await open[part].fill(String(amount));
  if (press.way) await open.dialog.getByRole("radio", { name: press.way, exact: true }).check();
  await open.take.click();
}

/**
 * Takes money on the order page, press after press, each stored before the
 * next. A press with both the rental and the deposit is one press for the
 * caller; today's windows need two.
 */
export async function takeMoney(page: Page, presses: Press[]) {
  for (const { rental, deposit, way } of presses)
    for (const one of [
      ...(rental === undefined ? [] : [{ rental, way }]),
      ...(deposit === undefined ? [] : [{ deposit, way }]),
    ]) {
      const { dialog } = await openMoney(page, "rental" in one ? "rental" : "deposit");
      await pressMoney(page, one);
      await expect(dialog).toBeHidden();
    }
}
