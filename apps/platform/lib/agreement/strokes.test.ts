/** The signature: in the database's numbers, and large enough to be one. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { addPoint, FIELD, startStroke, strokeLimits, strokePath, strokesBox, strokesProblem } from "./strokes";

const sql = readFileSync(
  new URL("../../../../supabase/migrations/20270101003720_platform_signed_agreements.sql", import.meta.url),
  "utf8",
);

describe("the same numbers as agreement_strokes_problem()", () => {
  it("strokes, points and the smallest size", () => {
    expect(sql).toContain(`jsonb_array_length(p_strokes) > ${strokeLimits.strokes}`);
    expect(sql).toContain(`v_numbers > ${strokeLimits.points * 2}`);
    expect(sql).toContain(`v_numbers < ${strokeLimits.leastPoints * 2} or greatest(v_wide, v_high) < ${strokeLimits.leastSize}`);
    expect(sql).toContain("not between 0 and 9999");
    expect(Math.max(FIELD.width, FIELD.height)).toBeLessThanOrEqual(9999);
  });
  it("what is a signature and what isn't", () => {
    expect(strokesProblem([])).toBe("missing");
    expect(strokesProblem([[1, 1, 2, 2]])).toBe("too_small");
    expect(strokesProblem([[1, 1, 5, 5, 9, 9, 20, 20, 29, 29]])).toBe("too_small");
    expect(strokesProblem([[1, 1, 5, 5, 9, 9, 20, 20, 31, 29]])).toBeNull();
    // Five points, but over two strokes: what counts is the whole.
    expect(strokesProblem([[0, 0, 40, 0], [0, 9, 9, 9, 9, 12]])).toBeNull();
  });
});

describe("drawing", () => {
  it("whole numbers inside the field, whatever the finger does", () => {
    const strokes = addPoint(startStroke([], 0.4, 1.6), 5000, -20);
    expect(strokes).toEqual([[0, 2, FIELD.width, 0]]);
  });
  it("a point that hardly moved is left out", () => {
    const one = startStroke([], 10, 10);
    expect(addPoint(one, 10.4, 10.2)).toBe(one);
  });
  // Its own limit: it draws the longest signature, point by point.
  it("never more strokes or points than the database takes", () => {
    let strokes: number[][] = [];
    for (let i = 0; i < strokeLimits.strokes + 5; i++) strokes = startStroke(strokes, i, 5);
    expect(strokes).toHaveLength(strokeLimits.strokes);
    strokes = [];
    strokes = startStroke(strokes, 0, 0);
    for (let i = 1; i < strokeLimits.points + 50; i++) strokes = addPoint(strokes, i % 2 ? 900 : 0, i % 400);
    expect(strokes.flat()).toHaveLength(strokeLimits.points * 2);
    expect(JSON.stringify(strokes).length).toBeLessThan(100 * 1024);
  }, 30_000);
  it("as a line, a dot too, and the box around it", () => {
    expect(strokePath([1, 2, 3, 4])).toBe("M1 2L3 4");
    expect(strokePath([1, 2])).toBe("M1 2L1 2");
    expect(strokesBox([[10, 20, 30, 5]])).toEqual({ x: 10, y: 5, width: 20, height: 15 });
  });
});
