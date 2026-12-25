/**
 * Looks for a figure as somebody would write it, for a test that proves
 * "this isn't in there". Three digits or letters looked for anywhere are now
 * and then part of a random id, a hash or a time's fraction, and the test
 * then fails for no reason.
 *
 * `expect(text).not.toMatch(asWritten("777", "777.00", "77700"))` finds
 * "฿777", `"owed":77700}` and "777.00 baht", and none of them inside
 * "0b777f…", "10:00:00.777Z" or a file's hash. Name every way the figure can
 * be written: on the screen, in the database's smallest unit, with a comma.
 */
export function asWritten(...ways: [string, ...string[]]): RegExp {
  const way = (text: string) => {
    const plain = text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
    // As long as a part of a UUID (8-4-4-4-12): then a hyphen beside it may
    // be the UUID's. Any other length can't be a whole part, so "line-40404"
    // is found.
    return [4, 8, 12].includes(text.length)
      ? `(?<!-)${plain}(?!-)`
      : plain;
  };
  return new RegExp(`(?<![\\w.])(?:${ways.map(way).join("|")})(?!\\w)`);
}
