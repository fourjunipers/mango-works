/**
 * Settings › Agreement, the database part: platform.agreement_versions and
 * save_agreement_terms() (supabase/migrations/*_platform_agreement_terms.sql).
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  seenWaitingForLock,
  sql,
  sqlBackground,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { full, plain, save, versionsOf, type SaveAnswer, type Texts } from "./agreement-terms";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 60_000 });

let shop: TestTenant;
let other: TestTenant;
const shops: TestTenant[] = [];
const fresh = async (label: string) => {
  const made = await createTenant(label);
  shops.push(made);
  return made;
};

beforeAll(async () => {
  [shop, other] = await Promise.all([fresh("agree"), fresh("agree-other")]);
}, 120_000);
afterAll(async () => {
  await Promise.all(shops.map((s) => deleteTenant(s)));
}, 120_000);

describe("saving", () => {
  it("the first save makes version 1, the next one version 2; the first stays as it was", async () => {
    const { owner, manager } = shop.members;
    expect(await save(owner.db, shop.id, 0, { en: full })).toEqual({ ok: true, version: 1 });
    const [first] = await versionsOf(shop);
    expect(first).toMatchObject({
      version: 1,
      format: 1,
      texts: { en: full },
      created_by: owner.id,
    });
    const th = { ...full, terms: "# ข้อ 1\n\nคืนรถให้ตรงเวลา ฿100" };
    expect(await save(manager.db, shop.id, 1, { en: full, th })).toEqual({
      ok: true,
      version: 2,
    });
    const both = await versionsOf(shop);
    expect(both).toHaveLength(2);
    expect(both[0]).toEqual(first);
    expect(both[1]).toMatchObject({ version: 2, texts: { en: full, th }, created_by: manager.id });
  });

  it("the hash is the SHA-256 of the format and the texts as they are stored", () => {
    const rows = sqlValue(
      `select encode(hash, 'hex') || ' ' || encode(convert_to(format || E'\\n' || texts::text, 'UTF8'), 'hex')
       from platform.agreement_versions where tenant_id = '${shop.id}' order by version;`,
    ).split("\n");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const [hash, stored] = row.split(" ");
      expect(createHash("sha256").update(Buffer.from(stored!, "hex")).digest("hex")).toBe(hash);
    }
  });

  it("the letters come back as they were sent: tags, quotes, backslashes and Thai", async () => {
    const mine = await fresh("agree-letters");
    const odd = `<script>alert("1")</script> & 'x' \\n \\u0041 {{name}} น้ำมัน ฿`;
    await save(mine.members.owner.db, mine.id, 0, { en: plain(odd) });
    expect((await versionsOf(mine))[0]!.texts).toEqual({ en: plain(odd) });
  });

  it("the audit names the version and its languages, and never a word of the text", () => {
    const rows = sqlValue(
      `select action || ' ' || after::text || ' ' || coalesce(before::text, 'none') from platform.audit_events
       where tenant_id = '${shop.id}' and entity = 'agreement_versions' order by id;`,
    );
    expect(rows.split("\n")).toEqual([
      'created {"format": 1, "version": 1, "languages": ["en"]} none',
      'created {"format": 1, "version": 2, "languages": ["en", "th"]} none',
    ]);
  });
});

describe("a colleague saved meanwhile", () => {
  it("the second is told, nothing is overwritten and nothing is added", async () => {
    const mine = await fresh("agree-stale");
    const { owner, manager } = mine.members;
    await save(owner.db, mine.id, 0, { en: plain("one") });
    expect(await save(owner.db, mine.id, 1, { en: plain("the owner's") })).toEqual({
      ok: true,
      version: 2,
    });
    const before = await versionsOf(mine);
    for (const base of [1, 0, 3])
      expect(await save(manager.db, mine.id, base, { en: plain("the manager's") })).toEqual({
        ok: false,
        reason: "stale",
        version: 2,
      });
    // The very same words from somebody else are still somebody else's save.
    expect(await save(manager.db, mine.id, 1, { en: plain("the owner's") })).toEqual({
      ok: false,
      reason: "stale",
      version: 2,
    });
    expect(await versionsOf(mine)).toEqual(before);
  });

  it("an answer that got lost: the same person's same save again is that version, not a second one", async () => {
    const mine = await fresh("agree-lost");
    const { owner } = mine.members;
    for (let i = 0; i < 2; i++)
      expect(await save(owner.db, mine.id, 0, { en: plain("one") })).toEqual({
        ok: true,
        version: 1,
      });
    // Nothing changed: no new version either.
    expect(await save(owner.db, mine.id, 1, { en: plain("one") })).toEqual({
      ok: true,
      version: 1,
    });
    expect(await versionsOf(mine)).toHaveLength(1);
  });

  const lit = (value: unknown) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;
  /** Two saves on one base, the second seen waiting for the first; `end` closes the first. */
  async function together(mine: TestTenant, base: number, end: "commit" | "rollback") {
    const call = (who: "owner" | "manager", text: string, mark: string) => `
      select set_config('request.jwt.claims', '${JSON.stringify({ sub: mine.members[who].id, role: "authenticated" })}', true);
      select platform.save_agreement_terms('${mine.id}', ${base}, ${lit({ en: plain(text) })})::text /* ${mark} */;`;
    const gate = await closedGate();
    const tag = randomUUID().slice(0, 8);
    const first = sqlBackground(
      `begin; ${call("owner", `first ${base}`, `a-${tag}`)} ${gate.wait(`held-${tag}`)} ${end};`,
    );
    await holding(`held-${tag}`, first);
    const second = sqlBackground(`begin; ${call("manager", `second ${base}`, `b-${tag}`)} commit;`);
    await seenWaitingForLock(`b-${tag}`);
    await gate.open();
    const read = ({ out, failed }: { out: string; failed: string }) => {
      expect(failed).toBe("");
      return JSON.parse(
        out.split("\n").findLast((l) => l.startsWith("{") && l.includes('"ok"'))!,
      ) as SaveAnswer;
    };
    return [read(await first), read(await second)];
  }

  it("two FIRST saves at the same moment: one is version 1, the other is told, with no error", async () => {
    const mine = await fresh("agree-race");
    expect(await together(mine, 0, "commit")).toEqual([
      { ok: true, version: 1 },
      { ok: false, reason: "stale", version: 1 },
    ]);
    // And two later ones the same.
    expect(await together(mine, 1, "commit")).toEqual([
      { ok: true, version: 2 },
      { ok: false, reason: "stale", version: 2 },
    ]);
    expect((await versionsOf(mine)).map((v) => v.texts)).toEqual([
      { en: plain("first 0") },
      { en: plain("first 1") },
    ]);
  });

  it("the first one of the two fails after all: the second is saved", async () => {
    const mine = await fresh("agree-race-undone");
    expect((await together(mine, 0, "rollback"))[1]).toEqual({ ok: true, version: 1 });
    expect((await versionsOf(mine)).map((v) => v.texts)).toEqual([{ en: plain("second 0") }]);
  });
});

describe("what is refused", () => {
  const long = (n: number) => "ก".repeat(n);
  const question = { ask: "Cover?", yes: "Yes", no: "No" };
  const cases: [string, unknown, string | null][] = [
    ["nothing", null, "texts"],
    ["a list", [], "texts"],
    ["no language", {}, "texts"],
    ["a third language", { en: plain("a"), de: plain("b") }, "texts"],
    ["a language that is a word", { en: "a" }, "en"],
    ["a missing part", { en: { terms: "a", ticks: [], question: null } }, "en"],
    ["a part too many", { en: { ...plain("a"), logo: "x" } }, "en"],
    ["empty terms", { en: plain(" \n ") }, "en.terms"],
    ["terms that are a number", { en: { ...plain("a"), terms: 5 } }, "en.terms"],
    ["20,000 letters", { en: plain(long(20_000)) }, null],
    ["20,001 letters", { th: plain(long(20_001)) }, "th.terms"],
    ["five tick boxes of 300", { en: { ...plain("a"), ticks: Array(5).fill(long(300)) } }, null],
    ["six tick boxes", { en: { ...plain("a"), ticks: Array(6).fill("x") } }, "en.ticks"],
    ["a tick box of 301", { en: { ...plain("a"), ticks: [long(301)] } }, "en.ticks"],
    ["an empty tick box", { en: { ...plain("a"), ticks: ["ok", " "] } }, "en.ticks"],
    ["a tick box that is an object", { en: { ...plain("a"), ticks: [{}] } }, "en.ticks"],
    ["tick boxes that are a word", { en: { ...plain("a"), ticks: "x" } }, "en.ticks"],
    ["a question with both answers", { en: { ...plain("a"), question } }, null],
    ["no answer for No", { en: { ...plain("a"), question: { ...question, no: "" } } }, "en.question"],
    ["no answer for Yes", { en: { ...plain("a"), question: { ask: "a", no: "b" } } }, "en.question"],
    ["answers with no question", { en: { ...plain("a"), question: { ...question, ask: " " } } }, "en.question"],
    ["a question of 301", { en: { ...plain("a"), question: { ...question, ask: long(301) } } }, "en.question"],
    ["an answer of 81", { en: { ...plain("a"), question: { ...question, yes: long(81) } } }, "en.question"],
    ["a question that is a word", { en: { ...plain("a"), question: "x" } }, "en.question"],
    ["an empty notice", { en: { ...plain("a"), notice: "" } }, "en.notice"],
    ["a notice of 5,001", { en: { ...plain("a"), notice: long(5001) } }, "en.notice"],
    ["two languages, tick boxes in one", { en: { ...plain("a"), ticks: ["x"] }, th: plain("b") }, "th.ticks"],
    ["two languages, the question in one", { en: plain("a"), th: { ...plain("b"), question } }, "en.question"],
  ];
  it.each(cases)("%s", (_, texts, field) => {
    const answer = sqlValue(
      `select coalesce(platform_private.agreement_texts_problem('${JSON.stringify(texts)}'::jsonb), 'fine');`,
    );
    expect(answer).toBe(field ?? "fine");
  });

  it("a refused save says which part and writes nothing; a base that is no number too", async () => {
    const mine = await fresh("agree-refused");
    const { db } = mine.members.owner;
    const texts: Texts = { en: { ...full, question: { ask: "Cover?", yes: "Yes", no: "" } } };
    expect(await save(db, mine.id, 0, texts)).toEqual({
      ok: false,
      reason: "invalid",
      field: "en.question",
    });
    for (const base of [null, -1])
      expect(await save(db, mine.id, base, { en: full })).toEqual({
        ok: false,
        reason: "invalid",
        field: "base",
      });
    expect(await versionsOf(mine)).toEqual([]);
  });
});

describe("a version is never changed or deleted", () => {
  it.each([
    `update platform.agreement_versions set texts = '{}'`,
    `update platform.agreement_versions set version = version`,
    `delete from platform.agreement_versions`,
  ])("%s: refused for the database's owner too", async (statement) => {
    const before = await versionsOf(shop);
    expect(before.length).toBeGreaterThan(0);
    const { failed } = sql(`${statement} where tenant_id = '${shop.id}';`);
    expect(failed).toContain("append_only");
    expect(await versionsOf(shop)).toEqual(before);
  });
  it("truncate is refused", () => {
    expect(sql("truncate platform.agreement_versions cascade;").failed).toContain("append_only");
  });
  it("it goes with its shop", async () => {
    const gone = await createTenant("agree-gone");
    await save(gone.members.owner.db, gone.id, 0, { en: full });
    await deleteTenant(gone);
    expect(await versionsOf(gone)).toEqual([]);
  });
});

describe("who may", () => {
  it("owner, manager and staff read; mechanics, drivers and another shop's members see nothing", async () => {
    const seen = async (member: TestTenant["members"]["owner"]) => {
      const { data, error } = await member.db
        .from("agreement_versions")
        .select("version")
        .eq("tenant_id", shop.id);
      expect(error).toBeNull();
      return data!.length;
    };
    const { owner, manager, staff, mechanic, driver } = shop.members;
    for (const member of [owner, manager, staff]) expect(await seen(member)).toBe(2);
    for (const member of [mechanic, driver, other.members.owner, other.members.staff])
      expect(await seen(member)).toBe(0);
  });

  it("owner and manager save; staff, mechanic, driver and another shop's owner don't, and nobody writes the table", async () => {
    const before = await versionsOf(shop);
    const { staff, mechanic, driver, owner } = shop.members;
    for (const member of [staff, mechanic, driver, other.members.owner])
      expect(await save(member.db, shop.id, 2, { en: plain("x") })).toEqual({
        ok: false,
        reason: "not_allowed",
      });
    const { error } = await owner.db.from("agreement_versions").insert({
      tenant_id: shop.id,
      version: 3,
      format: 1,
      texts: { en: plain("x") },
      hash: `\\x${"ab".repeat(32)}`,
      created_by: owner.id,
    });
    expect(error?.code).toBe("42501");
    expect(await versionsOf(shop)).toEqual(before);
  });
});
