import "server-only";
import { createHash } from "node:crypto";
import { agreementCopyPdf } from "../agreement/pdf";
import type { FilesConfig } from "./config";
import type { FilesDb } from "./connect";
import { dbWithDeadline, withDeadline } from "./deadline";
import type { Fetch } from "./google";
import { sendBytes } from "./upload";

/**
 * The copies of signed agreements for the shop's own Drive, beside the
 * customer's other files: right after a sign (one agreement), and by the
 * hourly work (what is still to be made).
 *
 * The database says which copy is wanted and notes the try, so two runs never
 * make the same one, and one that failed rests. The PDF is made here, in this
 * request's memory only, and goes the way of every file (sendBytes): a lost
 * answer, a silent or a full Drive leaves its row to the file work, and the
 * copy is wanted again only once it is known that it never arrived.
 *
 * Counts only: no shop, no order, no name and nothing Google said is in the
 * report or the log.
 */
export type CopiesReport = {
  tried: number;
  /** In the shop's Drive now. */
  copied: number;
  /** Not yet, or not known yet: the next runs see to it. */
  notYet: number;
  /** The database refused or failed: the run stopped there. */
  stopped: boolean;
};

/** A drawing and a send need about this long: none is begun with less left. */
const LEAST_MS = 3_000;

type Handed = { signed_at?: unknown; content?: { order?: { number?: unknown; time_zone?: unknown } } };

/** The day it was signed, at the shop, and the order's number: nothing about a person. */
export function copyName(agreement: unknown): string {
  const { signed_at, content } = agreement as Handed;
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: String(content?.order?.time_zone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(String(signed_at)));
  return `${day} agreement ${Number(content?.order?.number)}.pdf`;
}

export async function runAgreementCopies(
  config: FilesConfig,
  fetcher: Fetch,
  asServer: FilesDb,
  {
    tenantId,
    agreementId,
    limit = 20,
    perShop = 5,
    budgetMs = 15_000,
    until = Date.now() + budgetMs,
    silent = new Set<string>(),
  }: {
    tenantId?: string;
    /** This one alone: right after it was signed. */
    agreementId?: string;
    limit?: number;
    /** A shop that has just connected its Drive has many: some at a time, so the others get their turn. */
    perShop?: number;
    budgetMs?: number;
    /** The run's deadline, as a time: every call to Google and the database is cut off at it. */
    until?: number;
    /** The shops whose Drive was silent in this run: left out, and added to. */
    silent?: Set<string>;
  } = {},
): Promise<CopiesReport> {
  const report: CopiesReport = { tried: 0, copied: 0, notYet: 0, stopped: false };
  const capped = withDeadline(fetcher, until);
  const db = dbWithDeadline(asServer, until);
  /** Full, refused, or had their share: left out for the rest of this run. */
  const enough = new Set<string>();
  const perShopSoFar = new Map<string, number>();

  for (let round = 0; round < (agreementId ? 1 : limit) && until - Date.now() >= LEAST_MS; round += 1) {
    const next = await db.rpc("next_agreement_copy", {
      p_secret: config.dbSecret,
      ...(tenantId ? { p_tenant_id: tenantId } : {}),
      ...(agreementId ? { p_agreement_id: agreementId } : {}),
      ...(silent.size + enough.size > 0 ? { p_skip_tenant_ids: [...silent, ...enough] } : {}),
    });
    const answer = (next.data ?? {}) as { ok?: unknown; copy?: unknown };
    if (next.error || answer.ok !== true) return { ...report, stopped: true };
    if (answer.copy === null || answer.copy === undefined) break;
    const copy = answer.copy as { tenant_id?: unknown; agreement_id?: unknown; agreement?: unknown };
    if (typeof copy.tenant_id !== "string" || typeof copy.agreement_id !== "string") return { ...report, stopped: true };
    const shop = copy.tenant_id;
    report.tried += 1;
    const soFar = (perShopSoFar.get(shop) ?? 0) + 1;
    perShopSoFar.set(shop, soFar);
    if (soFar >= perShop) enough.add(shop);

    const paper = await agreementCopyPdf(copy.agreement);
    if (paper.kind !== "ready") {
      report.notYet += 1;
      continue;
    }
    const bytes = paper.pdf;
    const sent = await sendBytes(config, capped, db, {
      tenantId: shop,
      bytes,
      mime: "application/pdf",
      name: copyName(copy.agreement),
      until,
      start: () =>
        db.rpc("start_agreement_copy", {
          p_secret: config.dbSecret,
          p_tenant_id: shop,
          p_agreement_id: copy.agreement_id,
          p_size: bytes.length,
          p_sha256: createHash("sha256").update(bytes).digest("hex"),
        }),
    });
    if (sent.ok) {
      report.copied += 1;
      continue;
    }
    report.notYet += 1;
    if (sent.reason === "no_answer") silent.add(shop);
    else if (sent.reason === "drive_full" || sent.reason === "not_connected") enough.add(shop);
  }
  return report;
}
