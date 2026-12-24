/**
 * The browser's side of the CSV (sales plan, section 4 › CSV export). The
 * server says how many bytes the file has, in a header of its own, because
 * a compressed answer's content-length is another number. A file that isn't
 * whole is no file.
 */
export type CsvAnswer =
  | { kind: "ready"; file: Blob; name: string; rows: number }
  | { kind: "changed" | "not_allowed" | "signIn" | "failed" | "noAnswer" };

/** The whole file, over a slow phone too; after it nobody waits any more. */
const WITHIN_MS = 60_000;

export async function fetchCsv(href: string): Promise<CsvAnswer> {
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), WITHIN_MS);
  try {
    const answer = await fetch(href, {
      cache: "no-store",
      signal: late.signal,
    });
    if (answer.status === 409) return { kind: "changed" };
    // Not found is what anyone who may not see the reports is told.
    if (answer.status === 404) return { kind: "not_allowed" };
    if (!answer.ok) return { kind: "failed" };
    const type = answer.headers.get("content-type") ?? "";
    // Signed out, the address answers with the sign-in page.
    if (type.startsWith("text/html")) return { kind: "signIn" };
    const name = /filename="([\w-]+\.csv)"/.exec(
      answer.headers.get("content-disposition") ?? "",
    )?.[1];
    const file = await answer.blob();
    const bytes = answer.headers.get("x-report-bytes");
    const rows = answer.headers.get("x-report-rows");
    if (
      !type.startsWith("text/csv") ||
      !name ||
      !bytes ||
      !rows ||
      file.size !== Number(bytes)
    )
      return { kind: "failed" };
    return { kind: "ready", file, name, rows: Number(rows) };
  } catch {
    return { kind: late.signal.aborted ? "noAnswer" : "failed" };
  } finally {
    clearTimeout(timer);
  }
}
