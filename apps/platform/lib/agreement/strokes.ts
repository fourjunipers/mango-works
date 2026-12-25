/**
 * The signature: a list of strokes, each a flat list of its points
 * ([x, y, x, y, ...]), whole numbers in a field of one fixed size, whatever
 * the screen. The numbers are platform_private.agreement_strokes_problem()'s
 * (strokes.test.ts holds them to it).
 */
export type Strokes = number[][];

/** The field every signature is drawn in: the page scales a finger's place to it. */
export const FIELD = { width: 1000, height: 450 } as const;

export const strokeLimits = { strokes: 200, points: 10_000, leastPoints: 5, leastSize: 30 } as const;

const within = (value: number, most: number) => Math.min(most, Math.max(0, Math.round(value)));
const count = (strokes: Strokes) => strokes.reduce((sum, stroke) => sum + stroke.length / 2, 0);

/** The finger touches down. The same list again when there is no more room. */
export function startStroke(strokes: Strokes, x: number, y: number): Strokes {
  if (strokes.length >= strokeLimits.strokes || count(strokes) >= strokeLimits.points) return strokes;
  return [...strokes, [within(x, FIELD.width), within(y, FIELD.height)]];
}

/** The finger moves. The same list again when it hardly did, or there is no more room. */
export function addPoint(strokes: Strokes, x: number, y: number): Strokes {
  const last = strokes.at(-1);
  if (!last || count(strokes) >= strokeLimits.points) return strokes;
  const [toX, toY] = [within(x, FIELD.width), within(y, FIELD.height)];
  if (Math.hypot(toX - last.at(-2)!, toY - last.at(-1)!) < 2) return strokes;
  return [...strokes.slice(0, -1), [...last, toX, toY]];
}

/** The smallest box around the signature. */
export function strokesBox(strokes: Strokes) {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const stroke of strokes)
    for (let i = 0; i < stroke.length; i += 2) {
      left = Math.min(left, stroke[i]!);
      right = Math.max(right, stroke[i]!);
      top = Math.min(top, stroke[i + 1]!);
      bottom = Math.max(bottom, stroke[i + 1]!);
    }
  return right < left
    ? { x: 0, y: 0, width: 0, height: 0 }
    : { x: left, y: top, width: right - left, height: bottom - top };
}

/** Why this is no signature yet, or null. */
export function strokesProblem(strokes: Strokes): "missing" | "too_small" | null {
  if (strokes.length === 0) return "missing";
  const { width, height } = strokesBox(strokes);
  return count(strokes) < strokeLimits.leastPoints || Math.max(width, height) < strokeLimits.leastSize
    ? "too_small"
    : null;
}

/** One stroke as an SVG path; a dot is a line to itself, which round ends make visible. */
export function strokePath(stroke: readonly number[]): string {
  const points: string[] = [];
  for (let i = 0; i < stroke.length; i += 2) points.push(`${stroke[i]} ${stroke[i + 1]}`);
  return `M${points[0]}L${(points.length > 1 ? points.slice(1) : points).join("L")}`;
}
