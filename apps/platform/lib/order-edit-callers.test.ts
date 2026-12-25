import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Issue 245 item 3 (Mark, 15 Dec 2026: D2): Extend, Add products, Edit
 * return time and Change late charge send the figures their dialog showed,
 * and Confirm prices again and refuses total_changed when they differ
 * (issue 234). That holds while lib/order-edit-confirm.ts (confirmExtend(),
 * confirmAdd(), confirmEditReturn(), confirmChangeLate()) is the one place
 * that sends extend_rental, add_to_order, save_order, edit_return_time or
 * change_late_charge. A sender's name can travel as a variable
 * (`orderCall(db, fn, …)`), so this pins every file whose code (not its
 * comments) holds one of the five names as a string, .mts scripts
 * included: a new one fails here, so it is decided (compares what was
 * shown, or reviewed) before it lands.
 */
const ROOT = join(__dirname, "..", "..", "..");
const SKIP = new Set(["node_modules", ".next", "e2e", "tests", "dist", "coverage"]);
const isTest = (name: string) => /\.(test|spec)\.(tsx?|mts)$/.test(name);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return SKIP.has(entry.name) ? [] : sources(path);
    return /\.(tsx?|mts)$/.test(entry.name) && !isTest(entry.name) ? [path] : [];
  });
}

/** The code without its block and line comments. */
const withoutComments = (code: string) =>
  code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

/** One of the five names as a whole string ("save_order", not "save_order_settings"). */
const NAMED =
  /["'`](?:extend_rental|add_to_order|save_order|edit_return_time|change_late_charge)["'`]/;

describe("the five priced order edits' names outside the tests", () => {
  it("are sent by lib/order-edit-confirm.ts alone; every other file holds them only as a type, a list or a UI key", () => {
    const files = ["apps", "packages"]
      .flatMap((top) => sources(join(ROOT, top)))
      .filter((file) => NAMED.test(withoutComments(readFileSync(file, "utf8"))))
      .map((file) => relative(ROOT, file).split(sep).join("/"));
    expect(files).toEqual([
      // "Add customer": save_order with the customer alone. No charges and
      // no lines are sent, so nothing is priced and no figure is compared.
      "apps/platform/app/[tenant]/orders/[id]/customer-actions.ts",
      // UI only: the order page's action keys mapped to its dialogs
      // (edit_return_time, change_late_charge); it calls nothing by them.
      "apps/platform/app/[tenant]/orders/[id]/order-page-client.tsx",
      // UI only: the dialogs' kinds, titles and `may` switches; Confirm
      // goes through change-actions.ts to order-edit-confirm.ts.
      "apps/platform/components/order/change-dialogs.tsx",
      // UI only: History's event names.
      "apps/platform/components/order/history-card.tsx",
      // Sample data only: invented orders for the sheet's tests and pictures,
      // with the actions order_view offers a rental; it calls nothing.
      "apps/platform/components/order/sheet/sheet-samples.ts",
      // Type only: OrderFunction, the names orderCall() takes.
      "apps/platform/lib/order-calls.ts",
      // The one sender (confirmExtend(), confirmAdd(), confirmEditReturn(),
      // confirmChangeLate()).
      "apps/platform/lib/order-edit-confirm.ts",
      // UI only: the actions order_view offers a rental, and `may`.
      "apps/platform/lib/order-view-read.ts",
      // Type only: RentalActionKey.
      "apps/platform/lib/order-view.ts",
      // Type only: the generated database types.
      "packages/db/src/database.types.ts",
      // A list: the 14 price writers, signed platform_server (row 5.3);
      // it sends nothing.
      "packages/db/src/price-writers.ts",
    ]);
  });
});
