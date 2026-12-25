/**
 * The money lines as the page AND the PDF show them (drawing version 2): one
 * rule, so that one agreement reads the same in both. The database may keep
 * the months of a long rental in any order, and they are signed as they
 * came; here the lines of one kind of one rental stand by their dates, in
 * the places they had. A line without a date or a rental stays where it is.
 *
 * Like the words, never changed once an agreement was signed: another rule
 * is another drawing version.
 */
type Dated = { rental_id: string | null; kind: string; from: string | null };

export function inDateOrder<Line extends Dated>(lines: readonly Line[]): Line[] {
  const group = (line: Line) =>
    line.from === null || line.rental_id === null ? null : JSON.stringify([line.rental_id, line.kind]);
  const waiting = new Map<string, Line[]>();
  for (const line of lines) {
    const key = group(line);
    if (key !== null) waiting.set(key, [...(waiting.get(key) ?? []), line]);
  }
  for (const same of waiting.values()) same.sort((a, b) => Date.parse(a.from!) - Date.parse(b.from!));
  return lines.map((line) => {
    const key = group(line);
    return key === null ? line : waiting.get(key)!.shift()!;
  });
}
