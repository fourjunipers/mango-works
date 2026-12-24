/** What the Settings page sends, checked by the server before it saves. */
import { describe, expect, it, vi } from "vitest";
import { checkDraft, draftOf, emptyDraft, readDraft, type Draft } from "./form";
import { inventedText, inventedThai } from "./invented-text";
import { saveAgreement } from "./save";

const draft = (en: Partial<Draft["en"]>, th: Partial<Draft["th"]> = {}): Draft => ({
  en: { ...emptyDraft().en, ...en },
  th: { ...emptyDraft().th, ...th },
});
const problems = (d: Draft) => {
  const checked = checkDraft(d);
  return checked.ok ? [] : checked.problems;
};

describe("checkDraft()", () => {
  it("one language is enough; empty boxes are left out", () => {
    expect(checkDraft(draft({ terms: `\n${inventedText}\n `, ticks: ["", " I have\na licence. ", "", "", ""] }))).toEqual({
      ok: true,
      texts: {
        en: { terms: inventedText, ticks: ["I have a licence."], question: null, notice: null },
      },
    });
    expect(checkDraft(draft({}, { terms: inventedThai, notice: "ประกาศ" }))).toMatchObject({
      ok: true,
      texts: { th: { terms: inventedThai, notice: "ประกาศ" } },
    });
  });

  it("nothing written, or a language with everything but its terms, is refused", () => {
    expect(problems(draft({}))).toEqual([{ language: "en", part: "terms", problem: "empty" }]);
    expect(problems(draft({ terms: "a" }, { notice: "b" }))).toEqual([
      { language: "th", part: "terms", problem: "empty" },
    ]);
  });

  it("a letter that can't be printed is refused with its line, in every box", () => {
    expect(
      problems(
        draft({ terms: "one\ntwo\n☎ 山", ticks: ["ok", "☎", "", "", ""], ask: "Ж?", yes: "✔", no: "no", notice: "\nx\n☎" }),
      ),
    ).toEqual([
      { language: "en", part: "terms", problem: "letters", lines: [{ line: 3, letters: ["☎", "山"] }] },
      { language: "en", part: "tick1", problem: "letters", lines: [{ line: 1, letters: ["☎"] }] },
      { language: "en", part: "ask", problem: "letters", lines: [{ line: 1, letters: ["Ж"] }] },
      { language: "en", part: "yes", problem: "letters", lines: [{ line: 1, letters: ["✔"] }] },
      { language: "en", part: "notice", problem: "letters", lines: [{ line: 3, letters: ["☎"] }] },
    ]);
  });

  it("a question needs both answers, answers need a question", () => {
    expect(problems(draft({ terms: "a", ask: "Cover?", yes: "Yes" }))).toEqual([
      { language: "en", part: "no", problem: "empty" },
    ]);
    expect(problems(draft({ terms: "a", no: "No" }))).toEqual([
      { language: "en", part: "ask", problem: "empty" },
      { language: "en", part: "yes", problem: "empty" },
    ]);
  });

  it("too long is said with the most there may be; more marks on a letter than print too", () => {
    expect(
      problems(draft({ terms: "ก".repeat(20_001), ticks: ["x".repeat(301), "", "", "", ""], notice: "x".repeat(5001) })),
    ).toEqual([
      { language: "en", part: "terms", problem: "too_long", most: 20_000 },
      { language: "en", part: "tick0", problem: "too_long", most: 300 },
      { language: "en", part: "notice", problem: "too_long", most: 5000 },
    ]);
    const marked = `ก${"\u0E48".repeat(5)}`;
    expect(
      problems(
        draft({ terms: `ok\n${marked}`, ticks: ["ok", marked, "", "", ""], ask: marked, yes: marked, no: marked, notice: `\n\n${marked}` }),
      ),
    ).toEqual([
      { language: "en", part: "terms", problem: "marks", line: 2 },
      { language: "en", part: "tick1", problem: "marks", line: 1 },
      { language: "en", part: "ask", problem: "marks", line: 1 },
      { language: "en", part: "yes", problem: "marks", line: 1 },
      { language: "en", part: "no", problem: "marks", line: 1 },
      { language: "en", part: "notice", problem: "marks", line: 3 },
    ]);
  });

  it("two languages ask the same: tick box by tick box, and both or neither the question", () => {
    const question = { ask: "a?", yes: "b", no: "c" };
    expect(problems(draft({ terms: "a", ticks: ["x", "", "", "", ""], ...question }, { terms: "ข" }))).toEqual([
      { language: "th", part: "tick0", problem: "other_language" },
      { language: "th", part: "ask", problem: "other_language" },
    ]);
    // As many in each, but not the same ones: the second sentence would stand for the third.
    expect(
      problems(draft({ terms: "a", ticks: ["x", "y", "", "", ""] }, { terms: "ข", ticks: ["ก", " ", "ค", "", ""] })),
    ).toEqual([
      { language: "th", part: "tick1", problem: "other_language" },
      { language: "en", part: "tick2", problem: "other_language" },
    ]);
    expect(
      checkDraft(draft({ terms: "a", ticks: ["x", "", "y", "", ""] }, { terms: "ข", ticks: ["ก", "", "ค", "", ""] })),
    ).toMatchObject({ ok: true, texts: { en: { ticks: ["x", "y"] }, th: { ticks: ["ก", "ค"] } } });
  });

  it("what is stored comes back into the boxes", () => {
    const d = draft({ terms: "a", ticks: ["x", "y", "", "", ""], ask: "a?", yes: "b", no: "c", notice: "n" });
    const checked = checkDraft(d);
    expect(checked.ok && draftOf(checked.texts)).toEqual(d);
  });
});

describe("readDraft(): what a browser sends is not trusted", () => {
  it("anything but the boxes is refused", () => {
    const good = draft({ terms: "a" });
    expect(readDraft(JSON.parse(JSON.stringify(good)))).toEqual(good);
    for (const bad of [null, "x", {}, { en: good.en }, { ...good, en: { ...good.en, terms: 5 } }, { ...good, en: { ...good.en, ticks: ["x"] } }])
      expect(readDraft(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe("saveAgreement()", () => {
  const db = (data: unknown, error: { code?: string; message: string } | null = null) => ({
    rpc: vi.fn(async () => ({ data, error })),
  });
  const good = draft({ terms: "a" });

  it("sends the version the page was opened with, and answers the new one", async () => {
    const d = db({ ok: true, version: 4 });
    expect(await saveAgreement(d, "shop", 3, good)).toEqual({ ok: true, version: 4 });
    expect(d.rpc).toHaveBeenCalledWith("save_agreement_terms", {
      p_tenant_id: "shop",
      p_base: 3,
      p_texts: { en: { terms: "a", ticks: [], question: null, notice: null } },
    });
  });
  it("a letter that can't be printed never reaches the database", async () => {
    const d = db({ ok: true, version: 1 });
    expect(await saveAgreement(d, "shop", 0, draft({ terms: "☎" }))).toMatchObject({ ok: false, reason: "check" });
    expect(d.rpc).not.toHaveBeenCalled();
  });
  it("each refusal in a word", async () => {
    const answers: [unknown, { code?: string; message: string } | null, unknown][] = [
      [{ ok: false, reason: "stale", version: 5 }, null, { ok: false, reason: "stale", version: 5 }],
      [{ ok: false, reason: "not_allowed" }, null, { ok: false, reason: "not_allowed" }],
      [{ ok: false, reason: "invalid", field: "base" }, null, { ok: false, reason: "failed" }],
      [null, null, { ok: false, reason: "failed" }],
      [null, { code: "55P03", message: "" }, { ok: false, reason: "try_again" }],
      [null, { code: "57014", message: "" }, { ok: false, reason: "try_again" }],
      [null, { code: "40P01", message: "" }, { ok: false, reason: "try_again" }],
      [null, { code: "XX000", message: "" }, { ok: false, reason: "failed" }],
    ];
    for (const [data, error, answer] of answers)
      expect(await saveAgreement(db(data, error), "shop", 0, good)).toEqual(answer);
  });
});
