import "server-only";
/**
 * A signed agreement in, a PDF out; or an order's offer in, and out comes
 * the same paper to sign by hand. Drawn from what it is given and two font
 * files, and from nothing else: no database, no clock, no order, no shop, no
 * newer terms. Nothing is stored.
 *
 * Beside drawPaper(), which draws the papers with a number: a signed
 * agreement has a shape and a drawing number of its own.
 */
import { Sheet } from "../sheet";
import { readOffer, readSigned, type AgreementPaper } from "./content";
import { drawV2, outside } from "./v2";

export type AgreementDrawOptions = {
  /** TEST across every page: `!papersAreLive()`. No default, on purpose. */
  test: boolean;
  /** false: readable content, for the tests that compare it. */
  compress?: boolean;
};

function draw(
  paper: AgreementPaper,
  { test, compress = true }: AgreementDrawOptions,
) {
  const sheet = new Sheet({
    compress,
    language: paper.language,
    ...outside(paper),
  });
  drawV2(sheet, paper);
  return sheet.finish({ test, across: null });
}

/** `value`: the `agreement` of agreement_view(). */
export const drawAgreement = async (
  value: unknown,
  options: AgreementDrawOptions,
): Promise<Uint8Array> => draw(readSigned(value), options);

/** `value`: an agreement_offer() that is `ok`. */
export const drawAgreementToSign = async (
  value: unknown,
  { printedAt, ...options }: AgreementDrawOptions & { printedAt: string },
): Promise<Uint8Array> => draw(readOffer(value, printedAt), options);
