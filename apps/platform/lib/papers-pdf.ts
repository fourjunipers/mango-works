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
import { parsePaper } from "./papers/check";
import { limits, type Paper } from "./papers/content";
import { drawPaper } from "./papers/draw";
import { PaperContentError } from "./papers/errors";
import { unprintable } from "./papers/fonts";
import { papersAreLive } from "./papers/live";
import { LATEST_TEMPLATE } from "./papers/templates/index";
import { textProblem } from "./papers/thai";
import { isPaperId } from "./papers-kinds";
import { markPrinted } from "./papers-print";

type Client = Awaited<ReturnType<typeof createClient>>;

export type PdfAnswer =
  /** `name`: the file's name without ".pdf", letters, digits and "-". */
  | { kind: "ready"; pdf: Uint8Array; name: string }
  | { kind: "not_found" }
  /** The sample only: the shop's name or address isn't saved yet. */
  | { kind: "details_missing" }
  /** The sample only: registered for VAT, and no tax ID saved. */
  | { kind: "tax_id_missing" }
  /** The sample only: the saved details aren't the ones asked for. */
  | { kind: "changed" }
  | { kind: "failed" };

type Options = {
  /** "Print": the file asks its reader to print it at once. */
  print?: boolean;
  /** With `print`: the original once more, owner and manager. */
  originalAgain?: boolean;
  /** false: readable content, for tests. */
  compress?: boolean;
};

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
  { compress, print, originalAgain }: Options = {},
): Promise<PdfAnswer> {
  if (!isPaperId(id)) return { kind: "not_found" };
  let read = await readPaper(db, tenantId, id);
  if ("kind" in read) return read;
  // "Show" is no print: never counted, and always COPY / สำเนา, so that
  // nobody prints a second original from there. True without part 1.3.
  let copy = true;
  if (print) {
    // One that can't be drawn uses up no original.
    try {
      parsePaper(read.paper);
    } catch {
      return failed("draw", "content");
    }
    // The first print is the original, every later one says COPY /
    // สำเนา, as the database counts it. NOT YET TRIED ON THE DATABASE: until
    // papers part 1.3 is in, the answer is "not_there" and A SECOND PRINT
    // LOOKS LIKE AN ORIGINAL. It must be in before a real shop switches
    // papers on.
    const as = await markPrinted(db, tenantId, id, originalAgain);
    if (as === "not_found") return { kind: "not_found" };
    // Never an original on a guess.
    if (as === "failed") return { kind: "failed" };
    copy = as === "copy";
    if (as === "canceled" && read.paper.status !== "canceled") {
      // Canceled since it was read: it has to say so.
      read = await readPaper(db, tenantId, id);
      if ("kind" in read) return read;
    }
  }
  return drawn(read.paper, String(read.paper.number ?? "paper"), {
    test: !papersAreLive(),
    // An invoice is no paper with one original: it never says COPY.
    copy: copy && read.paper.kind !== "invoice",
    print,
    compress,
  });
}

/**
 * An order's summary: the invoice's drawing with no number, worked out by
 * order_summary() now and kept nowhere. An order that has none (a draft, one
 * of Moto Mangos, a shop with papers off) is "not found", as is another shop's.
 */
export async function summaryPdf(
  db: Client,
  tenantId: string,
  orderId: string,
  { compress }: Pick<Options, "compress"> = {},
): Promise<PdfAnswer> {
  if (!isPaperId(orderId)) return { kind: "not_found" };
  const { data, error } = await db.rpc("order_summary", {
    p_tenant_id: tenantId,
    p_order_id: orderId,
  });
  if (error) return failed("summary", error.code ?? "");
  const answer = data as {
    ok?: boolean;
    reason?: string;
    paper?: { content?: { order?: { number?: unknown } } };
  } | null;
  if (answer?.ok === false && answer.reason !== "paper_failed") return { kind: "not_found" };
  if (!answer?.ok || !answer.paper) return failed("summary", "answer");
  return drawn(answer.paper, `order-${String(answer.paper.content?.order?.number)}`, {
    test: !papersAreLive(),
    copy: false,
    compress,
  });
}

type Read = { paper: { kind?: unknown; number?: unknown; status?: unknown } } | PdfAnswer;

async function readPaper(db: Client, tenantId: string, id: string): Promise<Read> {
  const { data, error } = await db.rpc("document_view", {
    p_tenant_id: tenantId,
    p_document_id: id,
  });
  if (error) return failed("read", error.code ?? "");
  const answer = data as {
    ok?: boolean;
    paper?: { kind?: unknown; number?: unknown; status?: unknown };
  } | null;
  if (typeof answer?.ok !== "boolean") return failed("read", "answer");
  if (!answer.ok) return { kind: "not_found" };
  return answer.paper ? { paper: answer.paper } : failed("read", "answer");
}

/** The shop's own names as paper_text() keeps them: one that can't be printed is left out. */
const printableName = (name: string | undefined): string | null =>
  !name || textProblem(name, limits.name) || unprintable(name).length > 0 ? null : name;

/**
 * One paper with the shop's own saved details, for the owner to look at
 * before papers are switched on. An invented customer and rental; TEST
 * always stands across it, on a live site too; no paper is made and no
 * number is taken. `version`: the saved copy it has to be drawn from.
 */
export async function samplePdf(
  db: Client,
  tenantId: string,
  { compress, version, now = new Date() }: Options & { version?: string; now?: Date } = {},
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
  if (version !== undefined && (settings?.updated_at ?? "") !== version)
    return { kind: "changed" };
  if (!settings?.legal_name || !settings.address)
    return { kind: "details_missing" };
  if (settings.vat_registered && !settings.tax_id) return { kind: "tax_id_missing" };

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
        trade_name: tenant.name === settings.legal_name ? null : printableName(tenant.name),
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
      order: { number: 1, place: printableName(places.data?.[0]?.name) },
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
