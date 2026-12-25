/** One agreement, its money lines in the same order on the page and in the PDF. */
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { RentalPart } from "@/components/agreement/sheet-parts";
import { drawAgreementToSign } from "../papers/agreement/draw";
import { paperText, readPdf } from "@/tests/papers/read-pdf";
import type { OfferOrder } from "./offer";
import { sampleOffer } from "./pdf-samples";

it("months of a swapped bike and monthly extras, stored in any order", async () => {
  const offer = structuredClone(sampleOffer);
  const line = offer.order.lines[0]!;
  const made = (kind: string, name: string, from: string, amount: number) => ({ ...line, kind, name, amount, from: `${from}T03:00:00.000Z`, to: `${from.slice(0, 8)}28T03:00:00.000Z` });
  offer.order.lines = [
    made("period", "Click", "2027-02-01", 330000),
    made("extra", "Box", "2027-02-01", 440000),
    made("period", "PCX", "2027-01-01", 110000),
    made("extra", "Box", "2027-01-01", 220000),
  ];
  const amounts = (text: string) => text.match(/[1-4],\d00\.00/g)!.filter((a) => ["1,100.00", "2,200.00", "3,300.00", "4,400.00"].includes(a));
  const page = amounts(renderToStaticMarkup(<RentalPart order={offer.order as OfferOrder} language="en" />));
  expect(page).toEqual(["1,100.00", "2,200.00", "3,300.00", "4,400.00"]);
  const pdf = await readPdf(await drawAgreementToSign(offer, { test: true, compress: false, printedAt: "2026-12-25T00:00:00.000Z" }));
  expect(amounts(paperText(pdf))).toEqual(page);
});
