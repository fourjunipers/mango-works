/** A shop's papers by their letters (documents.kind). Pure, for screens too. */
export const paperKinds = ["TI", "RC", "CN", "RF", "DP", "DR", "INV"] as const;
export type PaperKindCode = (typeof paperKinds)[number];

/** The kinds a payment, a refund or a deposit gets today (no invoice before part 2.4). */
export const moneyPaperKinds = ["TI", "RC", "CN", "RF", "DP", "DR"] as const satisfies readonly PaperKindCode[];

/** Deposit slips: no sale, in a column of their own. */
export const isSlip = (kind: PaperKindCode) => kind === "DP" || kind === "DR";
/** Money that left the shop: a minus in the CSV, as in the Sales list. */
export const isMoneyOut = (kind: PaperKindCode) => kind === "CN" || kind === "RF" || kind === "DR";

/** A paper's or an order's id. Here, not beside the drawing: a page that asks doesn't carry pdfkit. */
export const isPaperId = (id: string) =>
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
