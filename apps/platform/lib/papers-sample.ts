/**
 * "Show the sample" opens it in a tab the page can't look into, so the page
 * asks for the same address itself: papers can be switched on only after the
 * sample really came back drawn, for exactly the saved details (the version
 * in the address; samplePdf() refuses any other).
 */
export type SampleLook =
  | { ok: true }
  /** `why`: the server's own words; null when it had none. */
  | { ok: false; why: string | null };

export async function sampleDrawn(
  url: string,
  ask: typeof fetch = fetch,
): Promise<SampleLook> {
  try {
    const answer = await ask(url, { cache: "no-store" });
    const type = answer.headers.get("content-type") ?? "";
    const body = await answer.text();
    if (answer.ok && type.startsWith("application/pdf") && body.startsWith("%PDF-"))
      return { ok: true };
    return { ok: false, why: !answer.ok && type.startsWith("text/plain") && body ? body : null };
  } catch {
    return { ok: false, why: null };
  }
}
