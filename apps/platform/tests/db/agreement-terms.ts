/**
 * Shared by the agreement tests: invented texts, and one save as a member.
 * NO TEXT OF A REAL SHOP'S AGREEMENT belongs in this repo.
 */
import { serviceClient, type Db, type TestTenant } from "./helpers";

export type Texts = Record<
  string,
  {
    terms: string;
    ticks: string[];
    question: { ask: string; yes: string; no: string } | null;
    notice: string | null;
  }
>;

export const plain = (terms: string): Texts[string] => ({
  terms,
  ticks: [],
  question: null,
  notice: null,
});

export const full: Texts[string] = {
  terms: "# Article 1: The vehicle\n\nBring it back **clean**.\n\n1. Mirror 500\n  a) left",
  ticks: ["I have a licence.", "I wear a helmet."],
  question: { ask: "Cover, see Article 5", yes: "Yes, please", no: "No, thank you" },
  notice: "We keep your name for the rental.",
};

export type SaveAnswer = {
  ok: boolean;
  version?: number;
  reason?: string;
  field?: string;
};

/** save_agreement_terms() as `db`: its answer, or the error's code. */
export async function save(
  db: Db,
  tenantId: string,
  base: unknown,
  texts: unknown,
): Promise<SaveAnswer | { code: string | undefined }> {
  const { data, error } = await db.rpc("save_agreement_terms", {
    p_tenant_id: tenantId,
    p_base: base as number,
    p_texts: texts as never,
  });
  return error ? { code: error.code } : (data as SaveAnswer);
}

/** The shop's versions as the server reads them, oldest first. */
export async function versionsOf(shop: TestTenant) {
  const { data, error } = await serviceClient()
    .from("agreement_versions")
    .select("*")
    .eq("tenant_id", shop.id)
    .order("version");
  if (error) throw error;
  return data;
}
