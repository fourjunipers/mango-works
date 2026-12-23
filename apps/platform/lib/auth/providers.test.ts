import { describe, expect, it } from "vitest";
import { enabledProviders, extraParams } from "./providers";

describe("enabledProviders", () => {
  it("lists configured providers, LINE first", () => {
    expect(enabledProviders("google, LINE")).toEqual(["line", "google"]);
    expect(enabledProviders("google")).toEqual(["google"]);
  });

  it("ignores unknown names and blanks", () => {
    expect(enabledProviders("apple,,facebook")).toEqual([]);
    expect(enabledProviders("")).toEqual([]);
    expect(enabledProviders(undefined)).toEqual([]);
  });
});

describe("extraParams", () => {
  it("after \"Use another account\", Google shows its account list and LINE gets nothing extra", () => {
    expect(extraParams("google", true)).toEqual({ prompt: "select_account" });
    expect(extraParams("line", true)).toBeUndefined();
  });

  it("any other sign-in: nothing extra", () => {
    expect(extraParams("google", false)).toBeUndefined();
    expect(extraParams("line", false)).toBeUndefined();
  });
});
