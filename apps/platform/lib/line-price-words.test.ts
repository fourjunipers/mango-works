import { describe, expect, it } from "vitest";
import { priceSaying } from "./line-price-words";

describe("priceSaying(): what the pencil says before Enter", () => {
  it.each([
    ["paid 750, now 660", { difference: -9000, balance: -9000 }, { key: "tooMuch", difference: 9000 }],
    ["paid 750, now 900", { difference: 15000, balance: 15000 }, { key: "toPay", difference: 15000 }],
    ["unpaid 750, now 660", { difference: -9000, balance: 66000 }, { key: "lessToPay", difference: 9000 }],
    ["300 of 750 paid, now 660", { difference: -9000, balance: 36000 }, { key: "lessToPay", difference: 9000 }],
    ["all but 50 paid, now 660", { difference: -9000, balance: -4000 }, { key: "lessThen", difference: 9000, balance: 4000 }],
    ["90 too much already, 60 more", { difference: 6000, balance: -3000 }, { key: "covered", difference: 6000 }],
    ["90 too much already, 150 more", { difference: 15000, balance: 6000 }, { key: "moreThen", difference: 15000, balance: 6000 }],
    ["paid to the last baht", { difference: -9000, balance: 0 }, { key: "lessToPay", difference: 9000 }],
  ] as const)("%s", (_, shown, said) => expect(priceSaying(shown)).toEqual(said));
});
