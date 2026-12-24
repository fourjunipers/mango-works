import "server-only";
/**
 * A paper as a PDF (documents-and-emails.md §10; part 2.1): read as the
 * signed-in member, drawn, handed back. Nothing is stored and nothing is
 * cached. The database decides who may read (document_view(): owner,
 * manager, staff of that very shop); every other answer is "not found".
 */
import { currencyExponent } from "@mango/core/currency";
import { vatOfGross } from "@mango/core/payment-vat";
import type { createClient } from "@mango/db/platform-server";
import type { Paper } from "./papers/content";
import { drawPaper } from "./papers/draw";
import { PaperContentError } from "./papers/errors";
import { papersAreLive } from "./papers/live";
import { LATEST_TEMPLATE } from "./papers/templates/index";

type Client = Awaited<ReturnType<typeof createClient>>;

export type PdfAnswer =
  /** `name`: the file's name without ".pdf", letters, digits and "-". */
  | { kind: "ready"; pdf: Uint8Array; name: string }
  | { kind: "not_found" }
  /** The sample only: the shop's name or address isn't saved yet. */
  | { kind: "details_missing" }
  | { kind: "failed" };

type Options = {
  /** "Print": the file asks its reader to print it at once. */
  print?: boolean;
  /** false: readable content, for tests. */
  compress?: boolean;
};

export const isPaperId = (id: string) =>
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

const failed = (step: string, code: string): PdfAnswer => {
  // Never what is on the paper: names and addresses.
  console.error("paper pdf failed", step, code);
  return { kind: "failed" };
};

async function drawn(
  paper: unknown,
  name: string,
  options: { test: boolean; copy: boolean } & Options,
): Promise<PdfAnswer> {
  try {
    const pdf = await drawPaper(paper, options);
    return { kind: "ready", pdf, name: name.replace(/[^\w-]/g, "_") };
  } catch (error) {
    return failed(
      "draw",
      error instanceof PaperContentError
        ? "content"
        : error instanceof Error
          ? error.name
          : "",
    );
  }
}

export async function paperPdf(
  db: Client,
  tenantId: string,
  id: string,
  { compress, print }: Options = {},
): Promise<PdfAnswer> {
  if (!isPaperId(id)) return { kind: "not_found" };
  const { data, error } = await db.rpc("document_view", {
    p_tenant_id: tenantId,
    p_document_id: id,
  });
  if (error) return failed("read", error.code ?? "");
  const answer = data as { ok?: boolean; paper?: { number?: unknown } } | null;
  if (typeof answer?.ok !== "boolean") return failed("read", "answer");
  if (!answer.ok) return { kind: "not_found" };
  return drawn(answer.paper, String(answer.paper?.number ?? "paper"), {
    test: !papersAreLive(),
    // COPY BELONGS HERE. The first print is the original and every later one
    // says COPY / สำเนา, as the database counts it. Nothing in the database
    // records a first print before part 1.3 is in, so until then A SECOND
    // PRINT LOOKS LIKE AN ORIGINAL. It must be in before a real shop
    // switches papers on.
    copy: false,
    print,
    compress,
  });
}

/**
 * One paper with the shop's own saved details, for the owner to look at
 * before papers are switched on. An invented customer and rental; TEST
 * always stands across it, on a live site too; no paper is made and no
 * number is taken.
 */
export async function samplePdf(
  db: Client,
  tenantId: string,
  { compress, now = new Date() }: Options & { now?: Date } = {},
): Promise<PdfAnswer> {
  const [saved, shop, pricing, taxes, places] = await Promise.all([
    db.from("document_settings").select("*").eq("tenant_id", tenantId),
    db.from("tenants").select("name, locale, currency").eq("id", tenantId),
    db
      .from("pricing_settings")
      .select("tax_inclusive, default_tax_profile_id")
      .eq("tenant_id", tenantId),
    db
      .from("tax_profiles")
      .select("id, rate_bp")
      .eq("tenant_id", tenantId)
      .is("archived_at", null)
      .order("rate_bp", { ascending: false }),
    db
      .from("locations")
      .select("name, timezone")
      .eq("tenant_id", tenantId)
      .eq("is_default", true),
  ]);
  const wrong = [saved, shop, pricing, taxes, places].find((r) => r.error);
  if (wrong?.error) return failed("sample", wrong.error.code ?? "");
  const tenant = shop.data?.[0];
  const settings = saved.data?.[0];
  if (!tenant) return { kind: "not_found" };
  if (!settings?.legal_name || !settings.address)
    return { kind: "details_missing" };

  const thai = tenant.locale.startsWith("th");
  const usual = pricing.data?.[0];
  const rate = settings.vat_registered
    ? ((
        taxes.data?.find((t) => t.id === usual?.default_tax_profile_id) ??
        taxes.data?.[0]
      )?.rate_bp ?? 0)
    : 0;
  const taxed = rate > 0;
  const decimals = currencyExponent(tenant.currency);
  const total = 1500 * 10 ** decimals;
  const vat = Number(vatOfGross(BigInt(total), taxed ? rate : null));
  // The wall clock at the shop: "2026-12-24T10:00".
  const at = new Intl.DateTimeFormat("sv-SE", {
    timeZone: places.data?.[0]?.timezone ?? "UTC",
    dateStyle: "short",
    timeStyle: "short",
  })
    .format(now)
    .replace(" ", "T");
  const date = at.slice(0, 10);
  const kind = taxed ? "TI" : "RC";
  const letters = settings.letters as Record<string, string>;
  const first = (settings.first_numbers as Record<string, number>)[kind] ?? 1;
  const paper: Paper = {
    kind: taxed ? "tax_invoice" : "receipt",
    template_version: LATEST_TEMPLATE,
    number: `${letters[kind]}-${date.slice(0, 4)}-${String(first).padStart(5, "0")}`,
    date,
    currency: tenant.currency,
    currency_exponent: decimals,
    total,
    status: "issued",
    replaces: null,
    content: {
      language: thai ? "th" : "en",
      seller: {
        legal_name: settings.legal_name,
        trade_name: tenant.name === settings.legal_name ? null : tenant.name,
        address: settings.address,
        tax_id: settings.tax_id,
        branch:
          settings.branch === null
            ? null
            : settings.branch === "head_office"
              ? { type: "head_office" }
              : { type: "branch", number: settings.branch },
        phone: null,
        email: null,
        footer: null,
        how_to_pay: null,
      },
      buyer: {
        name: thai ? "ลูกค้าตัวอย่าง" : "Sample Customer",
        address: null,
        tax_id: null,
        branch: null,
        nationality: null,
        passport_encrypted: null,
      },
      order: { number: 1, place: places.data?.[0]?.name ?? null },
      lines: [
        {
          kind: "charge",
          charge: "rental",
          title: thai ? "รายการตัวอย่าง" : "Sample rental",
          plate: null,
          starts: null,
          ends: null,
          quantity: null,
          list_price: null,
          discount: null,
          amount: total,
          rates: [taxed ? rate : null],
        },
      ],
      rate_groups: [
        { rate_bp: taxed ? rate : null, gross: total, net: total - vat, vat },
      ],
      prices_include_vat: usual?.tax_inclusive ?? true,
      payment: { method: "cash", at },
      corrects: null,
      reason: null,
      reason_typed: null,
      deposit_slip_numbers: null,
      deposit_held_after: null,
      deposit_return: null,
      bill: null,
      agreement: null,
    },
  };
  return drawn(paper, "sample", { test: true, copy: false, compress });
}
