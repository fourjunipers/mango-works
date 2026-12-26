/**
 * A developer's own keys never reach a built app under test
 * (testing/built-app.mts): every setting of payments, of the booking pages and
 * of sending emails that the platform's .env.example names is blanked. A test
 * that needs one gives a made-up one at `next start`. Names only, no value.
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { BLANKED } from "./built-app.mts";

const example = readFileSync(new URL("../../../apps/platform/.env.example", import.meta.url), "utf8");
const names = [...example.matchAll(/^((?:STRIPE|PAYMENTS|BOOKING|EMAIL_SENDING)[A-Z_]*)=/gm)].map((m) => m[1]!);

it("the example file names the settings this test is about", () => {
  expect(names).toEqual(expect.arrayContaining(["STRIPE_RESTRICTED_KEY", "PAYMENTS_DB_SECRET", "BOOKING_DB_SECRET"]));
});

it("each of them is blanked", () => {
  expect(names.filter((name) => !(BLANKED as readonly string[]).includes(name))).toEqual([]);
});
