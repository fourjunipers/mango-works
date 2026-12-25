import { expect, type Page } from "@playwright/test";

/**
 * The payment window of the order page, for the browser tests: opened, typed
 * into and pressed here and nowhere else, so that a change of the window is a
 * change of this file. In English. Refunds, and deposits given back, have
 * windows of their own and are not here.
 */

export type Way = "Cash" | "Transfer" | "Credit card" | "Other";
export type Part = "rental" | "deposit";
/**
 * One press: what is paid with it, in major units; "shown" is what the window
 * fills in. A part left out is emptied. Cash when no way is given.
 */
export type Press = {
  rental?: number | string;
  deposit?: number | string;
  way?: Way;
};

/** The window's own parts. */
export function moneyWindow(page: Page) {
  // By its heading: it can lie over the Pick up form.
  const dialog = page
    .getByRole("dialog")
    .filter({ has: page.getByRole("heading", { name: "Take payment", exact: true }) });
  return {
    dialog,
    rental: dialog.locator("#take-rental"),
    deposit: dialog.locator("#take-deposit"),
    /** The button that takes the money: "Take ฿2,750.00". */
    take: dialog.getByTestId("take-money").locator('button[type="submit"]'),
    way: (way: Way) => dialog.getByRole("radio", { name: way, exact: true }),
  };
}

/**
 * The window is there and has read the order, or shows what was sent and
 * lost. Its read waits behind a call that is still on its way (server actions
 * go one at a time): after 8 seconds it shows the page's numbers instead.
 */
async function opened(page: Page) {
  const open = moneyWindow(page);
  await expect(
    open.dialog.getByTestId("take-money").or(open.dialog.getByTestId("lost-answer")),
  ).toBeVisible({ timeout: 12_000 });
  return open;
}

/** Opens the window: "Take payment" on the page, or "Take deposit" on the deposit's line. */
export async function openMoney(page: Page, part: Part = "rental") {
  await page
    .getByRole("button", { name: part === "rental" ? "Take payment" : "Take deposit", exact: true })
    .first()
    .click();
  return opened(page);
}

/** The same window by the menu behind the dots, which also opens when nothing is owed. */
export async function openMoneyByMenu(page: Page) {
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Take payment" }).click();
  return opened(page);
}

/** Types one press into the open window and presses; waits for no answer. */
export async function pressMoney(page: Page, press: Press) {
  const open = moneyWindow(page);
  for (const part of ["rental", "deposit"] as const) {
    const amount = press[part];
    if (amount === "shown") await expect(open[part]).toHaveValue(/[1-9]/);
    else if (amount !== undefined) await open[part].fill(String(amount));
    else if (await open[part].isVisible()) await open[part].fill("");
  }
  await open.way(press.way ?? "Cash").check();
  await open.take.click();
}

/** Closes the window where it is open: money that is left is left. */
export async function leavePayment(page: Page) {
  const { dialog } = moneyWindow(page);
  if (!(await dialog.isVisible())) return;
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeHidden();
}

/**
 * Takes money on the order page, press after press, each stored before the
 * next. The window stays open between them while something is left to pay
 * now, and is closed at the end.
 */
export async function takeMoney(page: Page, presses: Press[]) {
  const { dialog } = moneyWindow(page);
  for (const press of presses) {
    if (!(await dialog.isVisible())) await openMoney(page);
    await pressMoney(page, press);
    // Stored: it closes, or starts anew with what is left and no way chosen.
    await expect
      .poll(
        async () =>
          !(await dialog.isVisible()) ||
          ((await dialog.getByTestId("take-money").isVisible()) &&
            (await dialog.locator('input[type="radio"]:checked').count()) === 0),
        { timeout: 15_000, message: "the payment window neither closed nor started anew" },
      )
      .toBe(true);
    await expect(dialog.getByTestId("refusal")).toHaveCount(0);
  }
  await leavePayment(page);
}
