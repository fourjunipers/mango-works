/**
 * Issue 114: which browser spec may use which demo bike is written in one
 * place (e2e/fleet-claims.ts) and checked here, not kept in comments.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CLAIMS, platesOf, SEED_FLEET, SEED_OWNS } from "../e2e/fleet-claims";

const dir = new URL("../e2e/", import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
const source = (file: string) => readFileSync(new URL(file, dir), "utf8");

/** A model as a file may name it: "Honda Click 160", "honda  click", or a constant. */
const modelPatterns: Record<string, RegExp> = Object.fromEntries(
  Object.keys(SEED_FLEET).map((model) => {
    const [make, first] = model.split(" ");
    // Not a placeholder ("e.g. Honda CB500X") or a test's own product ("E2E Honda …").
    return [model, new RegExp(`(?<!E2E |e\\.g\\. )\\b${make}\\s+${first}`, "i")];
  }),
);
const constants: Record<string, string> = {
  CLICK: "Honda Click 160",
  FAZZIO: "Yamaha Fazzio",
};

/** The seed plates and models a file names, as plates. */
function named(file: string): { plates: Set<string>; models: Set<string> } {
  const text = source(file);
  const plates = new Set(text.match(/\bDEMO-\d{3}\b/g) ?? []);
  const models = new Set<string>();
  for (const [model, pattern] of Object.entries(modelPatterns))
    if (pattern.test(text)) models.add(model);
  for (const [name, model] of Object.entries(constants))
    if (new RegExp(`\\b${name}\\b`).test(text)) models.add(model);
  return { plates, models };
}

describe("demo bikes in the browser tests (e2e/fleet-claims.ts)", () => {
  it("every claim is for a file that exists, and names real seed bikes", () => {
    const known = new Set([...Object.keys(SEED_FLEET), ...Object.values(SEED_FLEET).flat()]);
    for (const [file, claim] of Object.entries(CLAIMS)) {
      expect(files, `${file} is claimed but missing`).toContain(file);
      for (const n of [...(claim.books ?? []), ...(claim.reads ?? [])])
        expect(known.has(n), `${file} claims ${n}, not a seed bike`).toBe(true);
    }
  });

  it("no bike is booked by two files, and none books the seed's own model", () => {
    const booker = new Map<string, string>();
    for (const [file, claim] of Object.entries(CLAIMS)) {
      for (const model of SEED_OWNS)
        expect(claim.books ?? [], `${file} books the seed's ${model}`).not.toContain(model);
      for (const plate of platesOf(claim.books)) {
        const other = booker.get(plate);
        expect(other, `${plate} is booked by ${other} and ${file}`).toBeUndefined();
        booker.set(plate, file);
      }
    }
  });

  it("no file names a seed bike it has not claimed", () => {
    const unclaimed: string[] = [];
    for (const file of files) {
      if (file === "fleet-claims.ts") continue;
      const claim = CLAIMS[file] ?? {};
      const mine = [...(claim.books ?? []), ...(claim.reads ?? [])];
      const plates = new Set(platesOf(mine));
      const { plates: usedPlates, models } = named(file);
      for (const plate of usedPlates) if (!plates.has(plate)) unclaimed.push(`${file}: ${plate}`);
      for (const model of models) if (!mine.includes(model)) unclaimed.push(`${file}: ${model}`);
    }
    expect(unclaimed).toEqual([]);
  });

  it("the check sees a plate, a model by its short name and the constants", () => {
    expect(modelPatterns["Honda Scoopy (New Gen)"].test('"Honda Scoopy"')).toBe(true);
    expect(modelPatterns["Honda PCX 160"].test("honda  pcx160,,")).toBe(true);
    expect(modelPatterns["Yamaha Aerox 155 (2nd Gen)"].test("Yamaha Aerox")).toBe(true);
    expect(modelPatterns["Honda CB500X (2022-2023)"].test("Honda CB500X")).toBe(true);
    expect(modelPatterns["Honda CB500X (2022-2023)"].test("E2E Honda CB500X (2019)")).toBe(false);
    expect(modelPatterns["Honda CB500X (2022-2023)"].test("e.g. Honda CB500X 2022")).toBe(false);
  });
});
