import { describe, expect, it } from "vitest";
import { bookingPageConfig } from "./booking-page-config";

const secret = "0f".repeat(32);

describe("the booking page while nothing is paid", () => {
  it("is open only where the server says by name that it is not the real site", () => {
    for (const name of ["local", "test", "preview", "staging"])
      expect(bookingPageConfig({ BOOKING_ENVIRONMENT: name, BOOKING_DB_SECRET: secret }), name).toEqual({ secret });
    for (const name of [undefined, "", " ", "live", "production", "Staging", " staging ", "on", "true"])
      expect(bookingPageConfig({ BOOKING_ENVIRONMENT: name, BOOKING_DB_SECRET: secret }), String(name)).toBeNull();
  });
  it("is closed without its database secret, or with one that isn't 64 hex characters", () => {
    for (const wrong of [undefined, "", "abc", secret.slice(1), secret.toUpperCase(), `${secret}0`])
      expect(bookingPageConfig({ BOOKING_ENVIRONMENT: "test", BOOKING_DB_SECRET: wrong }), String(wrong)).toBeNull();
  });
});
