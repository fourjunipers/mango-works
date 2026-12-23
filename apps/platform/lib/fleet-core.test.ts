import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import th from "../messages/th.json";
import { CsvError, parseCsv, parseCsvRecords } from "./csv";
import { formatDistance, fromKm, toKm } from "./distance";
import {
  closureSchema,
  dbErrorKey,
  hoursSchema,
  locationSchema,
  modelSchema,
} from "./fleet";
import {
  formatMoney,
  minorExponent,
  moneyInputValue,
  parseMoney,
} from "./money";
import { fromLocalInput, toLocalInput } from "./shop-time";

describe("csv", () => {
  it("reads quoted fields, doubled quotes, and commas and line breaks inside quotes", () => {
    const records = parseCsvRecords(
      'a,b,c\r\n"x, y","say ""hi""","two\nlines"\r\nlast,,\n',
    );
    expect(records.map((r) => r.fields)).toEqual([
      ["a", "b", "c"],
      ["x, y", 'say "hi"', "two\nlines"],
      ["last", "", ""],
    ]);
    // The record after a multi-line field knows its real line.
    expect(records.map((r) => r.line)).toEqual([1, 2, 4]);
  });

  it("drops a byte-order mark and blank lines, and normalises headers", () => {
    const table = parseCsv("﻿Model, Frame Number\n\nPCX, F1\n  ,  \n");
    expect(table.headers).toEqual(["model", "frame_number"]);
    expect(table.rows).toEqual([
      { line: 3, values: { model: "PCX", frame_number: "F1" } },
    ]);
  });

  it("reads semicolon and tab separated exports", () => {
    expect(parseCsv("model;plate\nPCX;1กข-1234").rows[0].values).toEqual({
      model: "PCX",
      plate: "1กข-1234",
    });
    expect(parseCsv("model\tplate\nPCX\tAB 12").rows[0].values.plate).toBe(
      "AB 12",
    );
  });

  it("fills missing trailing fields with blanks", () => {
    expect(parseCsv("model,plate,colour\nPCX").rows[0].values).toEqual({
      model: "PCX",
      plate: "",
      colour: "",
    });
  });

  it("reports an empty file, an unclosed quote and a repeated header", () => {
    const code = (text: string) => {
      try {
        parseCsv(text);
      } catch (error) {
        return error instanceof CsvError ? [error.code, error.line] : error;
      }
    };
    expect(code("")).toEqual(["empty", 1]);
    expect(code('model\nPCX\n"oops')).toEqual(["unclosedQuote", 3]);
    expect(code("model,Model\nPCX,PCX")).toEqual(["duplicateHeader", 1]);
  });
});

describe("distance", () => {
  it("stores km and shows the shop's unit", () => {
    expect(fromKm(1000, "km")).toBe(1000);
    expect(fromKm(1000, "mi")).toBe(621.4);
    expect(toKm(100, "mi")).toBe(160.9);
    expect(toKm(100, "km")).toBe(100);
  });

  it("gives back the miles that were typed", () => {
    for (const miles of [0, 0.1, 12, 999.9, 12345.6, 87654.3])
      expect(fromKm(toKm(miles, "mi"), "mi")).toBe(miles);
  });

  it("formats in the viewer's locale", () => {
    expect(formatDistance(12345, "km", "en-GB")).toBe("12,345 km");
    expect(formatDistance(1609.344, "mi", "en-US")).toBe("1,000 mi");
    expect(formatDistance(12345, "km", "de-DE")).toBe("12.345 km");
  });

  it("in Thai too the unit is km or mi, never กม. (Mark, 23 Dec 2026)", () => {
    expect(formatDistance(12345, "km", "th")).toBe("12,345 km");
    expect(formatDistance(12345.6, "km", "th-TH")).toBe("12,345.6 km");
    expect(formatDistance(1609.344, "mi", "th")).toBe("1,000 mi");
    expect(JSON.stringify(th)).not.toMatch(/กม(?![\u0E00-\u0E7F])/);
  });
});

describe("money", () => {
  it("knows each currency's minor units", () => {
    expect(minorExponent("THB")).toBe(2);
    expect(minorExponent("JPY")).toBe(0);
    expect(minorExponent("VND")).toBe(0);
    expect(minorExponent("KWD")).toBe(3);
  });

  it("parses major units into integer minor units without floats", () => {
    expect(parseMoney("45000", "THB")).toBe(4500000);
    expect(parseMoney("45,000.50", "THB")).toBe(4500050);
    expect(parseMoney("0.07", "THB")).toBe(7);
    expect(parseMoney("1200000", "VND")).toBe(1200000);
    expect(parseMoney("1.234", "KWD")).toBe(1234);
  });

  it("refuses what isn't an amount in that currency", () => {
    expect(parseMoney("12.5", "JPY")).toBeNull();
    expect(parseMoney("12.345", "THB")).toBeNull();
    expect(parseMoney("-5", "THB")).toBeNull();
    expect(parseMoney("฿500", "THB")).toBeNull();
    expect(parseMoney("", "THB")).toBeNull();
    expect(parseMoney("99999999999999999999", "THB")).toBeNull();
  });

  it("round-trips through a form field and formats by locale", () => {
    expect(moneyInputValue(4500050, "THB")).toBe("45000.50");
    expect(moneyInputValue(7, "THB")).toBe("0.07");
    expect(moneyInputValue(1200000, "VND")).toBe("1200000");
    expect(parseMoney(moneyInputValue(4500050, "THB"), "THB")).toBe(4500050);
    expect(formatMoney(4500050, "THB", "en-US")).toMatch(/45,000\.50/);
    expect(formatMoney(1200000, "JPY", "ja-JP")).toMatch(/1,200,000/);
  });
});

describe("times typed in a location's time zone", () => {
  it("converts both ways with no fixed offset", () => {
    const bangkok = fromLocalInput("2026-11-10T09:30", "Asia/Bangkok")!;
    expect(bangkok.toISOString()).toBe("2026-11-10T02:30:00.000Z");
    expect(toLocalInput(bangkok, "Asia/Bangkok")).toBe("2026-11-10T09:30");
    // London: winter and summer differ by an hour.
    expect(
      fromLocalInput("2026-01-15T09:00", "Europe/London")!.toISOString(),
    ).toBe("2026-01-15T09:00:00.000Z");
    expect(
      fromLocalInput("2026-07-15T09:00", "Europe/London")!.toISOString(),
    ).toBe("2026-07-15T08:00:00.000Z");
  });

  it("handles the hour that is skipped and the hour that repeats", () => {
    // 29 Mar 2026, London: 01:30 doesn't exist; it moves forward to 02:30 BST.
    expect(
      fromLocalInput("2026-03-29T01:30", "Europe/London")!.toISOString(),
    ).toBe("2026-03-29T01:30:00.000Z");
    // 25 Oct 2026, London: 01:30 happens twice; take the earlier (BST).
    expect(
      fromLocalInput("2026-10-25T01:30", "Europe/London")!.toISOString(),
    ).toBe("2026-10-25T00:30:00.000Z");
  });

  it("refuses text that isn't a date and time", () => {
    expect(fromLocalInput("2026-02-30T10:00", "Asia/Bangkok")).toBeNull();
    expect(fromLocalInput("2026-11-10", "Asia/Bangkok")).toBeNull();
    expect(fromLocalInput("2026-11-10T25:00", "Asia/Bangkok")).toBeNull();
  });
});

describe("form rules", () => {
  it("a product needs a name", () => {
    const ok = modelSchema.safeParse({
      name: " PCX 160 white ",
      description: "",
      bookable_online: "on",
      min_age: "21",
      licence_class: "",
    });
    expect(ok.data).toMatchObject({
      name: "PCX 160 white",
      description: null,
      bookable_online: true,
      min_age: 21,
    });
    const bad = modelSchema.safeParse({ name: " " });
    expect(bad.error?.issues.map((i) => i.message)).toEqual(
      expect.arrayContaining(["required"]),
    );
  });

  it("a location takes any time zone and international phones only", () => {
    const location = {
      name: "Main shop",
      timezone: "America/New_York",
      address: "79/37 Soi Phumichit",
      maps_url: "",
      phone: "+66 85 055 0247",
      whatsapp: "",
      line_id: "",
      email: "",
    };
    expect(locationSchema.parse(location)).toMatchObject({
      phone: "+66850550247",
      whatsapp: null,
      maps_url: null,
    });
    const messages = (extra: object) =>
      locationSchema
        .safeParse({ ...location, ...extra })
        .error?.issues.map((i) => i.message);
    expect(messages({ phone: "085 055 0247" })).toEqual(["invalidPhone"]);
    for (const timezone of ["Asia/Atlantis", "+07:00", "Etc/GMT-7", ""])
      expect(messages({ timezone })).toEqual(["invalidTimezone"]);
    // Said under the field, in plain words, in both languages.
    expect(en.FormErrors.invalidTimezone).toBe(
      "Choose a time zone from the list.",
    );
    expect(th.FormErrors.invalidTimezone).toBe("เลือกเขตเวลาจากรายการ");
    expect(messages({ maps_url: "javascript:alert(1)" })).toEqual([
      "invalidUrl",
    ]);
    expect(messages({ email: "not-an-email" })).toEqual(["invalidEmail"]);
  });

  it("hours and closures must end after they start", () => {
    expect(
      hoursSchema.safeParse({ weekday: 1, open: "10:00", close: "18:00" })
        .success,
    ).toBe(true);
    expect(
      hoursSchema.safeParse({ weekday: 1, open: "18:00", close: "10:00" })
        .success,
    ).toBe(false);
    expect(
      closureSchema.safeParse({
        start_date: "2027-04-13",
        end_date: "2027-04-15",
        note: "Songkran",
        repeats_yearly: "on",
      }).data,
    ).toMatchObject({ repeats_yearly: true });
    expect(
      closureSchema.safeParse({
        start_date: "2027-04-15",
        end_date: "2027-04-13",
        note: "",
        repeats_yearly: "",
      }).success,
    ).toBe(false);
  });

  it("names database refusals", () => {
    expect(dbErrorKey({ code: "23P01", message: "conflicting key" })).toBe(
      "blockOverlap",
    );
    expect(
      dbErrorKey({ code: "23505", message: 'violates "units_plate_idx"' }),
    ).toBe("plateExists");
    expect(
      dbErrorKey({ code: "P0001", message: "unit_has_future_blocks" }),
    ).toBe("unit_has_future_blocks");
    expect(dbErrorKey({ code: "P0001", message: "unit_is_out" })).toBe(
      "unit_is_out",
    );
    // Stage 10: the two functions' own refusals have their own words.
    expect(dbErrorKey({ code: "22023", message: "invalid_renewal" })).toBe(
      "invalid_renewal",
    );
    expect(dbErrorKey({ code: "22023", message: "invalid_hours" })).toBe(
      "invalid_hours",
    );
    expect(dbErrorKey({ code: "P0001", message: "location_not_found" })).toBe(
      "location_not_found",
    );
    // The time-zone words for the owner-only refusal alone.
    expect(
      dbErrorKey({
        code: "42501",
        message: "Only an owner can change a location's time zone",
      }),
    ).toBe("timezoneOwnerOnly");
    expect(
      dbErrorKey({ code: "22023", message: "Unknown time zone: Mars/Base" }),
    ).toBe("saveFailed");
    expect(dbErrorKey({ code: "42501", message: "row-level security" })).toBe(
      "notAllowed",
    );
    expect(dbErrorKey({ code: "XX000", message: "boom" })).toBe("saveFailed");
  });
});
