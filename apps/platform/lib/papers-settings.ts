import "server-only";
import type { createClient } from "@mango/db/platform-server";
import { atMostOne } from "@mango/db/rows";
import { moneyPaperKinds, type PaperKindCode } from "./papers-kinds";
import type { PapersRead } from "./papers-data";
import { isOrderTryAgain } from "./try-again";

/**
 * Settings › Papers (part 2.1): the seller's details, the first numbers and
 * the switch, all through platform.save_document_settings(), which only the
 * shop's owner may call. The footer and the series' letters are left out.
 */
type Client = Awaited<ReturnType<typeof createClient>>;

export type PaperSettings = {
  /** Since when papers are on; null: off. */
  on: string | null;
  legalName: string;
  address: string;
  taxId: string;
  /** "", "head_office" or the five digits. */
  branch: string;
  vatRegistered: boolean;
  firstNumbers: Partial<Record<PaperKindCode, number>>;
  /** Series that began: their first number stays. */
  started: PaperKindCode[];
  /** The saved copy these are; null: nothing saved yet. */
  version: string | null;
};

const log = (step: string, code: string | undefined) =>
  console.error("paper settings failed", step, code ?? "");

export async function readPaperSettings(
  db: Client,
  tenantId: string,
): Promise<PapersRead<PaperSettings>> {
  const [saved, ...series] = await Promise.all([
    db.from("document_settings").select("*").eq("tenant_id", tenantId),
    ...moneyPaperKinds.map((kind) =>
      db.from("documents").select("id").eq("tenant_id", tenantId).eq("kind", kind).limit(1),
    ),
  ]);
  const wrong = saved.error ?? series.find((s) => s.error)?.error;
  if (wrong) {
    log("read", wrong.code);
    return { kind: "failed" };
  }
  const row = saved.data?.[0];
  return {
    kind: "ready",
    data: {
      on: row?.on_since ?? null,
      legalName: row?.legal_name ?? "",
      address: row?.address ?? "",
      taxId: row?.tax_id ?? "",
      branch: row?.branch ?? "",
      vatRegistered: row?.vat_registered ?? false,
      firstNumbers: (row?.first_numbers ?? {}) as PaperSettings["firstNumbers"],
      started: moneyPaperKinds.filter((_, i) => (series[i]?.data?.length ?? 0) > 0),
      version: row?.updated_at ?? null,
    },
  };
}

type Answer = { ok?: boolean; reason?: string; field?: string; kind?: string; details?: string[] };

export type SaveAnswer = { ok: true; version: string | null } | { ok: false; errors: Record<string, string> };

const longest = { legal_name: 200, address: 500, tax_id: 40 } as const;
/** The database's names of a detail, as the form's boxes. */
const boxOf = (detail: string) => (detail in longest || detail === "branch" ? detail : "form");

function errorKey(error: { code?: string }): string {
  if (isOrderTryAgain(error)) return "errors.tryAgain";
  log("save", error.code);
  return "errors.saveFailed";
}

/** The saved copy there is now: "" before the first save. */
async function versionNow(db: Client, tenantId: string): Promise<string | null> {
  const { data, error } = await atMostOne(
    db.from("document_settings").select("updated_at").eq("tenant_id", tenantId),
  );
  if (error) {
    log("version", error.code);
    return null;
  }
  return data?.updated_at ?? "";
}

/**
 * Saves the details; a refusal stands at its box and nothing is saved. The
 * form sends the version it was opened with: an old page never overwrites
 * what somebody else saved since. (Between this look and the save a moment
 * is left that only the database could close: docs/PROGRESS.md.)
 */
export async function savePaperSettings(
  db: Client,
  tenantId: string,
  get: (name: string) => string,
): Promise<SaveAnswer> {
  const errors: Record<string, string> = {};
  const text = (key: keyof typeof longest) => {
    const value = get(key).replaceAll("\r\n", "\n").trim();
    if (value.length > longest[key]) errors[key] = "errors.tooLong";
    return value || null;
  };
  const details = {
    legal_name: text("legal_name"),
    address: text("address"),
    tax_id: text("tax_id"),
  };
  let branch: string | null = get("branch") || null;
  if (branch === "branch") {
    branch = get("branch_number").trim();
    if (!/^[0-9]{5}$/.test(branch)) errors.branch_number = "errors.branch";
  }
  const first_numbers: Record<string, number | null> = {};
  for (const kind of moneyPaperKinds) {
    const typed = get(`first_${kind}`).trim();
    const number = typed === "" ? null : Number(typed);
    if (number !== null && (!/^[0-9]{1,9}$/.test(typed) || number < 1))
      errors[`first_${kind}`] = "errors.firstNumber";
    first_numbers[kind] = number;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const now = await versionNow(db, tenantId);
  if (now === null) return { ok: false, errors: { form: "errors.saveFailed" } };
  // "" too for somebody who may not read them: the database refuses that one.
  if (now !== "" && now !== get("version")) return { ok: false, errors: { form: "errors.changed" } };
  const { data, error } = await db.rpc("save_document_settings", {
    p_tenant_id: tenantId,
    p_settings: { ...details, branch, vat_registered: get("vat_registered") !== "", first_numbers },
  });
  if (error) return { ok: false, errors: { form: errorKey(error) } };
  const answer = data as Answer | null;
  // Not known: the form's next save is refused, which overwrites nothing.
  if (answer?.ok) return { ok: true, version: await versionNow(db, tenantId) };
  switch (answer?.reason) {
    case "not_allowed":
      return { ok: false, errors: { form: "errors.ownerOnly" } };
    case "unprintable":
      return { ok: false, errors: { [boxOf(answer.field ?? "")]: "errors.unprintable" } };
    case "branch_unfit":
      return { ok: false, errors: { branch_number: "errors.branch" } };
    case "series_started":
      return { ok: false, errors: { [`first_${answer.kind}`]: "errors.started" } };
    case "detail_missing":
      return {
        ok: false,
        errors: Object.fromEntries((answer.details ?? []).map((d) => [boxOf(d), "errors.needed"])),
      };
    case "tax_profile_unfit":
      return { ok: false, errors: { vat_registered: "errors.taxProfile" } };
    case "deposit_vat_unsettled":
      return { ok: false, errors: { vat_registered: "errors.depositVat" } };
  }
  log("save", "answer");
  return { ok: false, errors: { form: "errors.saveFailed" } };
}

const switchReasons = [
  "not_allowed",
  "papers_not_open",
  "detail_missing",
  "tax_profile_unfit",
  "deposit_vat_unsettled",
] as const;
export type SwitchRefusal =
  | (typeof switchReasons)[number]
  /** The details aren't those of the sample that was looked at. */
  | "changed"
  | "try_again"
  | "failed"
  | "no_answer";
export type SwitchAnswer =
  | { ok: true }
  | { ok: false; reason: SwitchRefusal; details?: string[] };

/**
 * Switches papers on, which nobody can undo. `version`: the saved copy the
 * owner saw on the sample. The details of that copy go along in the same
 * call, so what is switched on is what was looked at, whatever is saved
 * beside it.
 */
export async function switchPapersOn(
  db: Client,
  tenantId: string,
  version: string | null,
): Promise<SwitchAnswer> {
  const read = await readPaperSettings(db, tenantId);
  if (read.kind !== "ready") return { ok: false, reason: "failed" };
  const now = read.data;
  if (now.on) return { ok: true };
  if (now.version !== version) return { ok: false, reason: "changed" };
  const { data, error } = await db.rpc("save_document_settings", {
    p_tenant_id: tenantId,
    p_settings: {
      legal_name: now.legalName || null,
      address: now.address || null,
      tax_id: now.taxId || null,
      branch: now.branch || null,
      vat_registered: now.vatRegistered,
      switch_on: true,
    },
  });
  if (error) {
    if (isOrderTryAgain(error)) return { ok: false, reason: "try_again" };
    log("switch", error.code);
    return { ok: false, reason: error.code ? "failed" : "no_answer" };
  }
  const answer = data as Answer | null;
  if (answer?.ok) return { ok: true };
  const reason = switchReasons.find((r) => r === answer?.reason);
  if (!reason) {
    log("switch", "answer");
    return { ok: false, reason: "failed" };
  }
  return { ok: false, reason, ...(answer?.details ? { details: answer.details } : {}) };
}
